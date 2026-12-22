// Mission control: every thread on every machine, sized by urgency, or (Tab) everything open. Type to search, Enter to go,
// or name something new to start it. Opened over the window, so it draws agents in steps.
import { div, PathBuilder } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { closeOverlay, exec, props, run, setShared, spaces } from "herdr";
import { liveAgents } from "./live.js";
import { Finder } from "./finder.js";
import { icon } from "./menus.js";
import {
  age,
  columns,
  match,
  parseDetails,
  resume,
  threadKey,
} from "./model.js";
import { RED, GREEN } from "./puppet.js";
import { coreMachines } from "./spaces.js";
import { diff, pen } from "./strands.js";
import { DETAILS, ThreadStore } from "./threads.js";

const MODE = "threads.picker",
  HINTS = {
    threads: "Jump to a thread, or type a name to start one",
    all: "Find a thread, worktree, space, tab or agent",
  };
// What opening it learned about each thread, for the next time: thread key -> { at, details }.
const known = (globalThis.threadsDetails ??= new Map());
const FRESH = 60000;
const where = (m) => m ?? "This computer";
const cord = (hue) => {
  const p = PathBuilder.stroke(3);
  p.move_to(0, 9).cubic_bezier_to("100%", 9, "33%", 22, "66%", -4);
  return div()
    .relative()
    .h(18)
    .w_full()
    .child(
      window.paint_path(p.build(), hue).absolute().left(0).top(0).size_full(),
    );
};

export class Switcher {
  constructor(options, cx) {
    this.create = "create" in options; // only naming a new thread, on options.create first
    this.home = this.create
      ? options.create
      : (spaces().find((s) => s.active)?.machine ?? null);
    this.mode =
      !this.create && localStorage.getItem(MODE) === "all" ? "all" : "threads"; // the one you used last
    this.finder = new Finder(this);
    this.store = new ThreadStore(false);
    for (const [key, x] of known) this.store.details[key] = x.details;
    this.lists = { ...this.store.lists };
    this.machines = [];
    this.loaded = false; // connected ones besides this computer, once known
    this.query = "";
    this.at = null;
    this.showArchived = false;
    this.confirm = null;
    this.busy = null;
    this.error = null;
    this.handle = cx.focus_handle();
    this.scrolls = Object.fromEntries(
      ["need", "busy", "quiet", "archived"].map((id) => [
        id,
        ScrollHandle.new(),
      ]),
    );
    this.field();
    this.input.focus();
    cx.spawn(async (cx) => {
      this.fetch(null, cx);
      try {
        const all = await coreMachines();
        this.loaded = Boolean(all);
        this.machines = (all ?? [])
          .filter((m) => m.state === "connected")
          .map((m) => m.name);
        for (const m of this.machines) this.fetch(m, cx);
      } catch {}
      cx.notify();
    });
  }

  // A field's hint is set when it's made, so each view makes its own, with what you typed so far.
  field() {
    this.input = InputState.new({
      placeholder: this.create ? "Name the new thread" : HINTS[this.mode],
      value: this.query,
    });
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.at = this.confirm = this.error = null;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.pick(this.picked(), cx));
  }

  fetch(machine, cx) {
    cx.spawn(async (cx) => {
      try {
        const reply = JSON.parse(
          (
            await exec("thread", ["list", "--json", "--include-archived"], {
              on: machine,
              timeout: 10000,
            })
          ).stdout,
        );
        if (reply.ok) this.lists[machine ?? ""] = reply.data;
        cx.notify();
        // Goals and line counts, a few threads at a time.
        const old = (x) => {
          const k = known.get(threadKey(machine, x.slug));
          return (
            !k ||
            (x.state === "archived"
              ? k.updated !== x.updated_at
              : Date.now() - k.at > FRESH)
          );
        };
        const todo = (reply.data ?? [])
          .filter((x) => x.root && old(x))
          .sort(
            (a, b) =>
              Number(a.state === "archived") - Number(b.state === "archived"),
          );
        await Promise.all(
          [0, 1, 2].map(async () => {
            for (let x; (x = todo.shift());) {
              const r = await exec(
                "sh",
                [
                  "-c",
                  DETAILS,
                  "sh",
                  x.root,
                  ...(x.state === "archived" ? [] : (x.checkouts ?? [])),
                ],
                { on: machine, timeout: 15000 },
              );
              if (r.code !== 0) continue;
              const key = threadKey(machine, x.slug),
                details = (this.store.details[key] = parseDetails(r.stdout));
              known.set(key, {
                at: Date.now(),
                updated: x.updated_at,
                details,
              });
            }
          }),
        );
      } catch {} // keep the last known list
      cx.notify();
    });
  }

  online(machine) {
    return !machine || !this.loaded || this.machines.includes(machine);
  }

  entries(live) {
    const sp = spaces();
    return Object.entries(this.lists).flatMap(([name, list]) => {
      const machine = name || null;
      this.store.lists[name] = list;
      return this.store
        .group(
          machine,
          sp.filter((s) => (s.machine ?? null) === machine),
        )
        .groups.map((g) => {
          const key = threadKey(machine, g.thread.slug),
            look = this.store.look(machine, g, live),
            details = this.store.details[key] ?? { goal: "", stats: {} };
          return {
            ...look,
            ...details,
            key,
            g,
            machine,
            slug: g.thread.slug,
            archived: g.thread.state === "archived",
            trees: g.thread.checkouts ?? [],
            moods: look.agents.map((a) => a.mood),
            active: g.slots.some((s) => s.spaces.some((x) => x.active)),
          };
        });
    });
  }

  // { cols, fresh, best }: what's shown, the "New thread" rows, and where Enter goes.
  view() {
    const q = this.query.trim();
    const live = liveAgents(Date.now());
    let list = this.create ? [] : this.entries(live);
    if (this.mode === "all") return this.everything(q, list, live);
    if (q)
      list = list
        .map((e) => ({
          ...e,
          score:
            match(q, {
              ...e,
              agents: e.agents.map((a) => a.title),
              machine: where(e.machine),
            }) - (e.archived ? 40 : 0),
        }))
        .filter((e) => e.score > 0);
    const hidden =
      q || this.showArchived ? 0 : list.filter((e) => e.archived).length;
    if (hidden) list = list.filter((e) => !e.archived);
    const cols = columns(list),
      taken = list.some((e) => e.title.toLowerCase() === q.toLowerCase());
    const fresh = this.fresh(q, taken);
    const best = q
      ? list.reduce((a, b) => (b.score > (a?.score ?? 0) ? b : a), null)?.key
      : cols[0]?.items[0]?.key;
    return {
      live,
      cols,
      fresh,
      hidden,
      all: [...cols.flatMap((c) => c.items), ...fresh],
      best: best ?? fresh[0]?.key,
    };
  }

  // Rows that start a thread with the typed name, one per machine.
  fresh(q, taken) {
    const order = [
      this.home,
      ...[null, ...this.machines].filter((m) => m !== this.home),
    ].filter((m) => this.online(m));
    return q && (!taken || this.create)
      ? order.map((m) => ({ key: `new:${m ?? ""}`, fresh: true, machine: m }))
      : [];
  }

  everything(q, list, live) {
    const f = this.finder.view(q, list, live, Boolean(q || this.showArchived)),
      fresh = this.fresh(
        q,
        list.some((e) => e.title.toLowerCase() === q.toLowerCase()),
      );
    return {
      ...f,
      live,
      fresh,
      hidden:
        q || this.showArchived ? 0 : list.filter((e) => e.archived).length,
      all: [...f.all, ...fresh],
      best: f.best ?? fresh[0]?.key,
    };
  }

  show(mode, cx) {
    if (this.create || this.mode === mode) return;
    this.mode = mode;
    localStorage.setItem(MODE, this.mode);
    this.at = this.confirm = this.error = null;
    this.field();
    this.input.focus();
    cx.notify();
  }

  // Enter or a click: a thread goes where you left off, anything else straight to it.
  pick(node, cx) {
    if (!node || this.busy) return;
    if (node.fresh || node.g) this.go(node, cx);
    else if (node.e) this.go(node.e, cx);
    else if (!this.online(node.machine)) {
      this.error = `${node.machine} is offline`;
      cx.notify();
    } else {
      node.go(cx);
      this.close();
    }
  }

  // Keys bound in keys.json: ctrl-h/j/k/l to move, ctrl-f/g to pick a list. Herdr keeps Tab for itself.
  command(name, cx) {
    if (name.startsWith("show-")) return this.show(name.slice(5), cx);
    const by = {
      "go-left": [-1, 0],
      "go-right": [1, 0],
      "go-up": [0, -1],
      "go-down": [0, 1],
    }[name];
    if (!by) return;
    this.confirm = null;
    this.move(...by);
    cx.notify();
  }

  // What's on screen, unless something was typed since.
  shown() {
    return this.drawn?.query === this.query && this.drawn.mode === this.mode
      ? this.drawn.view
      : this.view();
  }

  picked(v = this.shown()) {
    return (
      v.all.find((e) => e.key === this.at) ??
      v.all.find((e) => e.key === v.best) ??
      null
    );
  }

  // Up and down stay in a column, then reach the "New thread" rows; left and right change column.
  move(dx, dy) {
    const v = this.shown(),
      on = this.picked(v);
    if (!on) return;
    const n = v.fresh.indexOf(on);
    if (n >= 0) {
      if (dy > 0 && v.fresh[n + 1]) this.at = v.fresh[n + 1].key;
      if (dy < 0)
        this.at =
          v.fresh[n - 1]?.key ??
          (this.mode === "all"
            ? v.items[0]?.at(-1)?.node.key
            : v.cols[0]?.items.at(-1).key) ??
          on.key;
      return;
    }
    if (this.mode === "all") {
      this.at =
        this.finder.step(v, on.key, dx, dy) ??
        (dy > 0 ? v.fresh[0]?.key : null) ??
        on.key;
      return;
    }
    const c = v.cols.findIndex((x) => x.items.includes(on)),
      i = v.cols[c].items.indexOf(on);
    if (dx) {
      const to = v.cols[(c + dx + v.cols.length) % v.cols.length].items;
      this.at = to[Math.min(i, to.length - 1)].key;
    } else
      this.at = (
        v.cols[c].items[i + dy] ??
        (dy > 0 ? v.fresh[0] : null) ??
        on
      ).key;
    const col = v.cols.find((x) => x.items.some((e) => e.key === this.at));
    if (col)
      this.scrolls[col.id]?.scroll_to_item(
        col.items.findIndex((e) => e.key === this.at),
      );
  }

  close() {
    closeOverlay(props().overlay);
  }

  async thread(machine, args) {
    const r = await exec("thread", [...args], { on: machine, timeout: 60000 });
    let reply;
    try {
      reply = JSON.parse(r.stdout);
    } catch {
      throw new Error(r.stderr.trim() || "The thread command gave no answer");
    }
    if (!reply.ok)
      throw new Error(reply.error?.message ?? "The thread command failed");
    setShared("threads.changed", Date.now()); // the sidebar reads its lists again
    return reply.data;
  }

  work(label, cx, job) {
    if (this.busy) return;
    this.busy = label;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await job();
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.input.focus();
      }
      this.busy = null;
      cx.notify();
    });
  }

  go(e, cx) {
    if (!e || this.busy) return;
    if (e.fresh) {
      const title = this.query.trim();
      if (title)
        this.work(`Creating “${title}”…`, cx, async () => {
          const made = await this.thread(e.machine, [
            "new",
            "--json",
            `--title=${title}`,
          ]);
          run("space.new", {
            name: title,
            folder: made.root,
            machine: e.machine ?? "",
          });
        });
      return;
    }
    if (!this.online(e.machine)) {
      this.error = `${e.machine} is offline`;
      cx.notify();
      return;
    }
    if (e.archived) {
      if (this.confirm !== e.key) {
        this.confirm = this.at = e.key;
        cx.notify();
        return;
      }
      this.work(`Restoring “${e.title}”…`, cx, async () => {
        await this.thread(e.machine, ["restore", "--json", e.slug]);
        const open = resume(e.g); // archiving leaves its spaces open
        if (open) run("space.select", { id: open.id });
        else
          run("space.new", {
            name: e.title,
            folder: e.g.thread.root,
            machine: e.machine ?? "",
          });
      });
      return;
    }
    this.store.open(e.machine, e.g, true, cx);
    this.close();
  }

  place(t, e) {
    if (!e.machine && !e.fresh && this.size?.width < 1200) return div(); // the title needs the room
    return h_flex()
      .gap(6)
      .items_center()
      .flex_none()
      .text_size(12)
      .text_color(t.dim)
      .child(icon(e.machine ? "server" : "monitor", 12))
      .child(where(e.machine));
  }

  agent(t, a, slot, now, size) {
    const loud = a.mood === "blocked" || a.mood === "ready",
      since = a.since ? age(now - a.since) : "";
    return h_flex()
      .id(`mc-agent-${a.address}`)
      .h(size * 1.9)
      .gap(11)
      .items_center()
      .rounded(8)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(a.title)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.close();
        a.open();
      })
      .child(pen(a, size, false))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(13.5)
          .text_color(loud ? t.foreground : a.mood === "idle" ? t.dim : t.muted)
          .child(a.title),
      )
      .when(Boolean(slot), (el) =>
        el.child(div().flex_none().text_size(12).text_color(t.dim).child(slot)),
      )
      .child(
        div()
          .flex_none()
          .text_size(12.5)
          .text_color(
            a.mood === "blocked" ? RED : a.mood === "done" ? GREEN : t.dim,
          )
          .child(
            a.mood === "ready"
              ? "Your turn"
              : a.mood === "done"
                ? "Done"
                : since,
          ),
      );
  }

  card(t, e, on, big, now, live) {
    const agents = e.g.slots
      .flatMap((s) =>
        s.spaces.flatMap((x) =>
          (live.get(x.id) ?? []).map((a) => ({ a, slot: s.key })),
        ),
      )
      .sort(
        (x, y) =>
          Number(y.a.mood === "blocked") - Number(x.a.mood === "blocked"),
      );
    const need = e.agents.find((a) => a.mood === "blocked");
    return v_flex()
      .id(`mc-${e.key}`)
      .flex_none()
      .p(big ? 22 : 16)
      .gap(big ? 12 : 9)
      .rounded(big ? 16 : 13)
      .cursor_pointer()
      .bg(on ? t.selected : t.surface)
      .border(2)
      .border_color(on ? t.accent : need ? RED + "99" : t.surface)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.go(e, cx))
      .child(
        h_flex()
          .items_center()
          .gap(10)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(big ? 24 : 17)
              .font_semibold()
              .text_color(t.foreground)
              .child(e.title),
          )
          .child(this.place(t, e)),
      )
      .when(Boolean(need?.since), (el) =>
        el.child(
          div()
            .text_size(13.5)
            .font_medium()
            .text_color(RED)
            .child(
              `Waiting on you for ${age(now - need.since).replace("now", "under a minute")}`,
            ),
        ),
      )
      .when(big && Boolean(e.goal), (el) =>
        el.child(
          div()
            .max_h(42)
            .overflow_hidden()
            .text_size(13.5)
            .line_height("20px")
            .text_color(t.muted)
            .child(e.goal),
        ),
      )
      .child(cord(e.hue))
      .child(
        v_flex().children(
          agents.map(({ a, slot }) =>
            this.agent(t, a, slot, now, big ? 19 : 17),
          ),
        ),
      )
      .when(e.trees.length > 0, (el) =>
        el.child(
          h_flex()
            .gap(16)
            .flex_wrap()
            .children(
              e.trees.map((name) =>
                h_flex()
                  .gap(7)
                  .items_center()
                  .text_size(12.5)
                  .text_color(t.muted)
                  .child(name)
                  .when(
                    Boolean(e.stats[name]?.add || e.stats[name]?.del),
                    (x) => x.child(diff(e.stats[name])),
                  ),
              ),
            ),
        ),
      );
  }

  line(t, e, on) {
    const has = (m) => e.moods.includes(m),
      sure = this.confirm === e.key;
    const note = sure
      ? "Press Enter again to restore it"
      : e.archived
        ? e.goal || "Archived"
        : has("done")
          ? "Finished, not looked at yet"
          : has("ready")
            ? "Your turn"
            : e.goal || (e.agents.length ? "Asleep" : "No agents");
    return h_flex()
      .id(`mc-${e.key}`)
      .h(56)
      .flex_none()
      .px(12)
      .gap(12)
      .items_center()
      .rounded(10)
      .cursor_pointer()
      .border(2)
      .border_color(on ? t.accent : t.chrome)
      .when(on, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .when(!this.online(e.machine), (el) => el.opacity(0.55))
      .on_click((_e, cx) => this.go(e, cx))
      .child(
        e.archived
          ? icon("archive", 15).text_color(t.dim)
          : div().flex_none().w(22).h(3).rounded(2).bg(e.hue),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(
            div()
              .truncate()
              .text_size(14)
              .text_color(e.archived ? t.muted : t.foreground)
              .child(e.title),
          )
          .child(
            div()
              .truncate()
              .text_size(12)
              .text_color(
                sure
                  ? t.accent
                  : has("done")
                    ? GREEN
                    : has("ready")
                      ? t.foreground
                      : t.dim,
              )
              .child(note),
          ),
      )
      .child(
        v_flex()
          .flex_none()
          .items_end()
          .gap(2)
          .child(this.place(t, e))
          .child(
            div()
              .text_size(12)
              .text_color(t.dim)
              .child(e.touched ? age(Date.now() - e.touched) : ""),
          ),
      );
  }

  render(t) {
    const v = this.view(),
      to = this.picked(v),
      on = to?.key,
      now = Date.now(),
      live = v.live,
      all = this.mode === "all",
      q = this.query.trim();
    this.drawn = { query: this.query, mode: this.mode, view: v };
    const grow = { need: 5, busy: 4.4, quiet: 3.6, archived: 3.2 };
    const key = (k, what) =>
      h_flex()
        .gap(7)
        .items_center()
        .child(
          div()
            .px(6)
            .py(2)
            .rounded(5)
            .bg(t.raised)
            .text_color(t.foreground)
            .font_family("Geist Mono")
            .text_size(11.5)
            .child(k),
        )
        .child(what);
    const fresh = v.fresh.map((e) =>
      h_flex()
        .id(e.key)
        .h(44)
        .flex_none()
        .px(14)
        .gap(12)
        .items_center()
        .rounded(10)
        .cursor_pointer()
        .border(2)
        .border_color(e.key === on ? t.accent : t.chrome)
        .when(e.key === on, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.go(e, cx))
        .child(icon("plus", 15).text_color(t.muted))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(14)
            .text_color(t.foreground)
            .child(`New thread “${q}”`),
        )
        .child(this.place(t, e)),
    );
    return v_flex()
      .id("mission-control")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .on_size_change((size, cx) => {
        this.size = size;
        cx.notify();
      })
      .bg(t.chrome)
      .px(28)
      .pt(24)
      .pb(16)
      .gap(20)
      .on_key_down((e, cx) => {
        const k = e.key,
          free = !this.query;
        if (k === "down" || k === "up") this.move(0, k === "down" ? 1 : -1);
        else if (free && (k === "left" || k === "right"))
          this.move(k === "right" ? 1 : -1, 0);
        else return;
        this.confirm = null;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        h_flex()
          .flex_none()
          .h(50)
          .px(16)
          .gap(12)
          .rounded(13)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .items_center()
          .child(icon("search", 17).text_color(t.dim))
          .child(
            Input.new(this.input)
              .flex_1()
              .h_full()
              .text_size(16)
              .text_color(t.foreground),
          )
          .when(!this.create, (el) =>
            el.child(
              h_flex()
                .flex_none()
                .gap(10)
                .items_center()
                .child(
                  h_flex()
                    .p(3)
                    .gap(2)
                    .rounded(9)
                    .bg(t.chrome)
                    .children(
                      [
                        ["threads", "Threads"],
                        ["all", "Everything"],
                      ].map(([id, name]) =>
                        h_flex()
                          .id(`mc-mode-${id}`)
                          .h(28)
                          .px(12)
                          .items_center()
                          .rounded(7)
                          .text_size(13)
                          .cursor_pointer()
                          .text_color(this.mode === id ? t.foreground : t.dim)
                          .when(this.mode === id, (x) => x.bg(t.selected))
                          .on_click((_e, cx) => this.show(id, cx))
                          .child(name),
                      ),
                    ),
                )
                .child(
                  key("Ctrl F G", "to switch")
                    .text_size(12.5)
                    .text_color(t.dim),
                ),
            ),
          ),
      )
      .when(Boolean(this.busy || this.error), (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(13)
            .text_color(this.error ? RED : t.muted)
            .child(this.error ?? this.busy ?? ""),
        ),
      )
      .when(all && v.cols.length > 0, (el) =>
        el.child(this.finder.render(t, v, on, now)),
      )
      .when(all && !v.cols.length, (el) =>
        el.child(
          div()
            .flex_1()
            .text_size(14)
            .text_color(t.dim)
            .child(q ? "Nothing open matches" : "Nothing open yet"),
        ),
      )
      .when(!all, (el) =>
        el.child(
          h_flex()
            .flex_1()
            .min_h(0)
            .gap(24)
            .items_start()
            .children(
              (all ? [] : v.cols).map((c) =>
                v_flex()
                  .flex_basis(0)
                  .flex_grow(grow[c.id])
                  .min_w(0)
                  .max_w(640)
                  .h_full()
                  .min_h(0)
                  .gap(12)
                  .child(
                    h_flex()
                      .flex_none()
                      .gap(9)
                      .items_center()
                      .text_size(14.5)
                      .font_medium()
                      .text_color(t.foreground)
                      .child(c.title)
                      .child(
                        div().text_color(t.dim).child(String(c.items.length)),
                      ),
                  )
                  .child(
                    v_flex()
                      .id(`mc-col-${c.id}`)
                      .flex_1()
                      .min_h(0)
                      .gap(c.id === "need" || c.id === "busy" ? 12 : 2)
                      .overflow_y_scrollbar()
                      .mode("hover")
                      .track_scroll(this.scrolls[c.id])
                      .children(
                        c.items.map((e) =>
                          c.id === "need" || c.id === "busy"
                            ? this.card(
                                t,
                                e,
                                e.key === on,
                                c.id === "need",
                                now,
                                live,
                              )
                            : this.line(t, e, e.key === on),
                        ),
                      ),
                  ),
              ),
            )
            .when(!v.cols.length && !this.create, (el) =>
              el.child(
                div()
                  .text_size(14)
                  .text_color(t.dim)
                  .child(
                    q
                      ? "No thread matches"
                      : "No threads yet. Type a name to start one.",
                  ),
              ),
            ),
        ),
      )
      .when(fresh.length > 0, (el) =>
        el.child(v_flex().flex_none().gap(2).children(fresh)),
      )
      .child(
        h_flex()
          .flex_none()
          .gap(22)
          .text_size(12.5)
          .text_color(t.dim)
          .child(
            key(
              "Enter",
              this.create || to?.fresh
                ? "Create"
                : to?.archived || to?.kind === "archived"
                  ? "Restore"
                  : !all || to?.kind === "thread"
                    ? "Open where you left off"
                    : to?.shut
                      ? "Open it"
                      : "Go there",
            ),
          )
          .child(key("Ctrl H J K L", "or arrows to move"))
          .child(key("Esc", "Close"))
          .child(div().flex_1())
          .when(v.hidden > 0, (el) =>
            el.child(
              div()
                .id("mc-archived")
                .cursor_pointer()
                .hover((s) => s.text_color(t.foreground))
                .on_click((_e, cx) => {
                  this.showArchived = true;
                  cx.notify();
                })
                .child(`Show ${v.hidden} archived`),
            ),
          ),
      );
  }
}
