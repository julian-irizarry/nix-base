// Threads: `thread list` on every machine, and their rows in the sidebar.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  exec,
  layoutOptions,
  notify,
  openOverlay,
  readTextFile,
  run,
  setShared,
  shared,
  spaces,
} from "herdr";
import {
  arrange,
  group,
  leadOf,
  most,
  moved,
  parseDetails,
  resume,
  spare,
  tabRoom,
  threadKey,
} from "./model.js";
import {
  HUES,
  cord,
  crew,
  headHeight,
  knot,
  stem,
  strand,
  summary,
  style,
  quiet,
  quietDiff,
  lineRow,
  cardBody,
  little,
  twig,
} from "./strands.js";
import { RED } from "./puppet.js";
import { addWorktree } from "./add.js";
import { marks, NOTE, noteRow, notes } from "./tabs.js";

// A card's color. In a see-through window it's mixed with near-black and mostly filled in, so the desktop doesn't wash it out.
const cardColor = (
  hue,
  much = layoutOptions().opacity === "solid" ? 0.09 : 0.045,
) => {
  const hex = (n) => Math.round(n).toString(16).padStart(2, "0");
  if (layoutOptions().opacity === "solid") return hue + hex(much * 255);
  const mixed = [1, 3, 5].map((at, i) =>
    hex(
      parseInt(hue.slice(at, at + 2), 16) * much + [15, 15, 18][i] * (1 - much),
    ),
  );
  return `#${mixed.join("")}cc`;
};

const load = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const icon = (name, size) =>
  svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const OPENING = 20000,
  LIST = 120000,
  DETAIL = 60000,
  GREY = "#8b91a0";
// The goal line, then each worktree's lines changed since it left the main branch.
export const DETAILS = `cd "$1" || exit 1; shift; export GIT_OPTIONAL_LOCKS=0
grep -m1 '^\\*\\*Goal\\*\\*' HANDOFF.md 2>/dev/null || echo
for w; do (cd "$w" 2>/dev/null || exit 0
b=$(git merge-base HEAD origin/HEAD 2>/dev/null || git rev-parse HEAD 2>/dev/null) || exit 0
printf '%s\\t%s\\n' "$w" "$(git diff --shortstat "$b" 2>/dev/null)"); done`;

export const newThread = (machine) =>
  openOverlay({
    mod: "threads-side",
    kind: "dialog",
    width: 620,
    height: 260,
    props: { create: machine },
  });

// In the folder from Settings (scratch_folder), else home: without a folder it would start in the terminal's, and belong to that thread.
export function newScratch(machine, cx) {
  const open = async () => {
    const r = await exec(
      "sh",
      [
        "-c",
        'd=$1; case $d in "~"*) d=$HOME${d#"~"};; esac; cd "$d" 2>/dev/null || cd; pwd',
        "sh",
        layoutOptions().scratch_folder ?? "~/sources",
      ],
      { on: machine, timeout: 10000 },
    );
    if (r.code !== 0)
      throw new Error(r.stderr.trim() || "No folder to open it in");
    run("space.new", { machine: machine ?? "", folder: r.stdout.trim() });
  };
  cx.spawn(() =>
    open().catch((e) => {
      notify({
        title: "Couldn't open a new space",
        body: String(e?.message ?? e),
        level: "error",
      });
    }),
  );
}

// The person's order: threads.order { machine: [slug] } and threads.machines [name]. Shared, so the menu can write it too.
export function reorder(kind, machine, ids) {
  if (kind === "machine") setShared("threads.machines", ids);
  else
    setShared("threads.order", {
      ...(shared("threads.order") ?? {}),
      [machine ?? ""]: ids,
    });
}

// The one thread the sidebar shows, or null for all of them. Shared, so the menu can set it.
export const focused = () => shared("threads.focus") ?? null;
export const focusOn = (key) => setShared("threads.focus", key);

export class ThreadStore {
  constructor(persist) {
    this.persist = persist;
    // machine ("" here) -> its last known threads. Mission control starts from the sidebar's.
    this.lists = persist
      ? load("threads.lists", {})
      : { ...globalThis.threadsLists };
    if (persist) globalThis.threadsLists = this.lists;
    this.counts = {}; // machine -> { path, count, at }: the thread command's change counter at the last list
    // localStorage is per mod and props, so what mission control needs too is shared.
    this.last = shared("threads.last") ?? load("threads.last", {}); // thread key -> the space last used in it
    this.expanded = load("threads.expanded", null);
    this.othersFolded = new Set(load("threads.othersFolded", []));
    this.guesses = {}; // colors given by a copy that can't save them
    this.details = {}; // thread key -> { goal, stats }
    this.drag = null; // { kind, machine, id, over } while the button is down
    this.errors = {}; // machine -> why its list couldn't be read
    this.asking = new Set();
    this.opening = new Map(); // folder being opened -> when it was asked for
    this.seen = null;
  }

  save(key, value) {
    if (!this.persist) return;
    if (key === "last") setShared(`threads.${key}`, { ...value });
    else localStorage.setItem(`threads.${key}`, JSON.stringify(value));
  }

  // The thread command counts its changes in a file, and reading that starts no program. HANDOFF.md
  // edits aren't counted, so now and then the list is read anyway.
  async unchanged(machine) {
    const c = (this.counts[machine ?? ""] ??= {});
    if (!c.path) {
      const r = await exec(
        "sh",
        [
          "-c",
          'printf %s "${THREAD_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/thread}/generation"',
        ],
        { on: machine, timeout: 10000 },
      );
      if (r.code !== 0) return false;
      c.path = r.stdout;
    }
    const now = await readTextFile(c.path, { on: machine }),
      same = now === c.count && Date.now() - (c.at ?? 0) < LIST;
    c.count = now;
    return same;
  }

  // `sure`: read the lists even if nothing seems to have changed.
  refresh(names, cx, sure) {
    for (const machine of names) {
      const name = machine ?? "";
      if (this.asking.has(name)) continue;
      this.asking.add(name);
      cx.spawn(async (cx) => {
        const known = this.lists[name],
          before = JSON.stringify([this.lists[name], this.errors[name]]);
        try {
          if (
            (await this.unchanged(machine)) &&
            !sure &&
            known &&
            !this.errors[name]
          ) {
            this.asking.delete(name);
            return;
          }
          const r = await exec("thread", ["list", "--json"], {
            on: machine,
            timeout: 10000,
          });
          const reply = JSON.parse(r.stdout);
          if (!reply.ok)
            throw new Error(reply.error?.message ?? "thread list failed");
          this.lists[name] = reply.data;
          this.counts[name].at = Date.now();
          delete this.errors[name];
        } catch (e) {
          this.errors[name] = String(e?.message ?? e); // keep the last known list
        }
        this.asking.delete(name);
        if (JSON.stringify([this.lists[name], this.errors[name]]) === before)
          return;
        this.save("lists", this.lists);
        this.recolor(name, known);
        this.refreshDetails(cx, true);
        cx.notify();
      });
    }
  }

  forget(names) {
    const gone = Object.keys(this.lists).filter(
      (name) => name && !names.includes(name),
    );
    if (!gone.length) return;
    for (const name of gone) delete this.lists[name];
    this.save("lists", this.lists);
  }

  group(machine, spaces) {
    const all = group(this.lists[machine ?? ""] ?? [], spaces);
    const ids = arrange(
      all.groups.map((g) => g.thread.slug),
      shared("threads.order")?.[machine ?? ""],
    );
    all.groups.sort(
      (a, b) => ids.indexOf(a.thread.slug) - ids.indexOf(b.thread.slug),
    );
    return all;
  }

  // The focused thread went away (archived, deleted, its machine removed): show all again.
  // `gone`: whether a machine is known not to be there any more.
  unfocus(groups, gone) {
    const key = focused();
    if (!key || !this.persist) return;
    let machine, slug;
    try {
      [machine, slug] = JSON.parse(key);
    } catch {
      focusOn(null);
      return;
    }
    const listed = this.lists[machine ?? ""] && !this.errors[machine ?? ""];
    if (
      gone(machine) ||
      (listed &&
        !groups.get(machine)?.groups.some((g) => g.thread.slug === slug))
    )
      focusOn(null);
  }

  // A focused thread hides the other machines, so going to a space of no thread there leaves the focus.
  trackOther(space) {
    const seen = space?.id ?? null;
    if (
      this.persist &&
      seen &&
      this.seenOther !== undefined &&
      this.seenOther !== seen &&
      focused() &&
      !focused().startsWith(`[${JSON.stringify(space.machine ?? null)},`)
    )
      focusOn(null);
    this.seenOther = seen;
    if (!seen) return;
    const key = `others-${space.machine ?? ""}`;
    if (this.last[key] === seen) return;
    this.last[key] = seen; // where the Spaces heading goes
    this.save("last", this.last);
  }

  // Showing a space expands its thread and makes it the one to come back to.
  track(machine, groups) {
    for (const g of groups) {
      const active = g.slots.flatMap((s) => s.spaces).find((s) => s.active);
      if (!active) continue;
      const key = threadKey(machine, g.thread.slug);
      const seen = `${key}${active.id}`;
      if (seen === this.seen) return;
      this.seen = seen;
      if (this.last[key] !== active.id) {
        this.last[key] = active.id;
        this.save("last", this.last);
      }
      this.expand(key);
      if (this.persist && focused() && focused() !== key) focusOn(key); // the focus goes where you go
    }
  }

  expand(key) {
    this.expanded = key;
    this.save("expanded", key);
  }

  foldOthers(name) {
    if (!this.othersFolded.delete(name)) this.othersFolded.add(name);
    this.save("othersFolded", [...this.othersFolded]);
  }

  isOpening(machine, folder) {
    return (
      Date.now() - (this.opening.get(`${machine ?? ""}:${folder}`) ?? 0) <
      OPENING
    );
  }

  openSlot(machine, thread, slot, connected, cx) {
    if (slot.spaces.length) {
      run("space.select", { id: slot.spaces[0].id });
      return;
    }
    // Herdr opens a folder twice if asked twice, so a second click waits for the first.
    if (!connected || this.isOpening(machine, slot.folder)) return;
    this.opening.set(`${machine ?? ""}:${slot.folder}`, Date.now());
    run("space.new", {
      name: slot.key || thread.title,
      folder: slot.folder,
      machine: machine ?? "",
    });
    cx.timer.after(OPENING, (cx) => cx.notify());
    cx.notify();
  }

  open(machine, g, connected, cx) {
    const key = threadKey(machine, g.thread.slug);
    this.expand(key);
    const space = resume(g, this.last[key]);
    if (space) run("space.select", { id: space.id });
    else if (g.slots.length)
      this.openSlot(machine, g.thread, g.slots[0], connected, cx);
    cx.notify();
  }

  // threads.hues { thread key: its place in HUES }. Shared, so the menu can write it too.
  hues() {
    return { ...this.guesses, ...(shared("threads.hues") ?? {}) };
  }

  paint(key, i) {
    if (this.persist)
      setShared("threads.hues", {
        ...(shared("threads.hues") ?? {}),
        [key]: i,
      });
    else this.guesses[key] = i;
  }

  // The colors of the other threads there are now; archived and deleted ones don't hold theirs.
  used(key) {
    const hues = this.hues();
    return Object.entries(this.lists)
      .flatMap(([name, list]) =>
        list.map((x) => threadKey(name || null, x.slug)),
      )
      .filter((k) => k !== key && k in hues)
      .map((k) => hues[k]);
  }

  // A thread keeps its color until the person picks another.
  hue(key) {
    let i = shared("threads.hues")?.[key] ?? this.guesses[key];
    if (i === undefined)
      this.paint(key, (i = spare(this.used(key), HUES.length)));
    return HUES[i % HUES.length];
  }

  // A thread that came back (restored) takes a free color if its own was given away.
  recolor(name, known) {
    if (!known) return;
    for (const { slug } of this.lists[name] ?? []) {
      const key = threadKey(name || null, slug),
        old = this.hues()[key];
      if (old === undefined || known.some((x) => x.slug === slug)) continue;
      const i = spare(this.used(key), HUES.length, old);
      if (i !== old) this.paint(key, i);
    }
  }

  // The goal and line counts of the expanded thread. Refs and files are only read. `now`: something may have changed them.
  refreshDetails(cx, now) {
    const key = this.expanded;
    if (
      !key ||
      this.detailing === key ||
      (!now &&
        key === this.detailed?.key &&
        Date.now() - this.detailed.at < DETAIL)
    )
      return;
    let machine, slug;
    try {
      [machine, slug] = JSON.parse(key);
    } catch {
      this.expand(null);
      return;
    }
    const thread = (this.lists[machine ?? ""] ?? []).find(
      (x) => x.slug === slug,
    );
    if (!thread?.root || this.errors[machine ?? ""]) return;
    this.detailing = key;
    cx.spawn(async (cx) => {
      const before = JSON.stringify(this.details[key]);
      try {
        const r = await exec(
          "sh",
          ["-c", DETAILS, "sh", thread.root, ...(thread.checkouts ?? [])],
          { on: machine, timeout: 15000 },
        );
        if (r.code === 0) this.details[key] = parseDetails(r.stdout);
      } catch {} // keep what it showed
      if (this.detailing === key) this.detailing = null;
      this.detailed = { key, at: Date.now() };
      if (JSON.stringify(this.details[key]) !== before) cx.notify();
    });
  }

  // What strands.js draws: the thread, its color and the agents in its spaces.
  look(machine, g, live) {
    const { thread } = g,
      agents = g.slots
        .flatMap((s) => s.spaces)
        .flatMap((s) => live.get(s.id) ?? []);
    const lead = leadOf(g, live);
    if (lead) lead.lead = true;
    const touched = Math.max(
      (thread.handoff_mtime ?? 0) * 1000,
      Date.parse(thread.updated_at) || 0,
      ...agents.map((a) => a.since ?? 0),
    );
    return {
      title: thread.title ?? thread.slug,
      hue: this.hue(threadKey(machine, thread.slug)),
      agents,
      touched,
      trees: g.slots.map((s) => s.spaces.length > 0),
    };
  }

  // The second press of a double click. The first one may have moved the rows, so it's about the thread that got that one.
  second(e, cx) {
    const p = this.pressed;
    if (e.click_count !== 2 || !p || Date.now() - p.at > 600) return;
    this.drag = this.pressed = null;
    this.expand(p.key);
    focusOn(focused() === p.key ? null : p.key);
    cx.notify();
  }

  // Under a focused thread: how many are hidden, and whether they need you.
  hidden(t, count, need, nav) {
    nav.add({ id: "threads-hidden", stays: true, go: () => focusOn(null) });
    return nav.ring(
      t,
      "threads-hidden",
      h_flex()
        .id("threads-hidden")
        .h(30)
        .mt(6)
        .px(12)
        .gap(8)
        .flex_none()
        .items_center()
        .rounded(8)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip("Show all threads")
        .on_click((_e, cx) => {
          focusOn(null);
          cx.notify();
        })
        .child(
          div()
            .flex_1()
            .text_size(12)
            .text_color(t.dim)
            .child(`${count} other ${count === 1 ? "thread" : "threads"}`),
        )
        .when(need > 0, (el) =>
          el.child(
            div()
              .text_size(12)
              .text_color(RED)
              .child(need === 1 ? "1 needs you" : `${need} need you`),
          ),
        )
        .child(icon("chevron-down", 11).text_color(t.dim)),
    );
  }

  // Press, move and release on `el`: a click, or a drop among `ids` of the same kind and machine.
  drags(t, el, handle, { kind, machine, id, ids, click, drop }) {
    const d = this.drag,
      mine = d?.kind === kind && d.machine === machine;
    const from = mine ? ids.indexOf(d.id) : -1,
      at = ids.indexOf(id);
    handle.on_mouse_down("left", () => {
      this.drag = { kind, machine, id, over: id };
    });
    return el
      .relative()
      .when(mine && d.id === id && d.over !== id, (e) => e.opacity(0.5))
      .when(mine && d.over === id && d.id !== id, (e) =>
        e.child(
          div()
            .absolute()
            .left(0)
            .right(0)
            .h(2)
            .rounded(1)
            .bg(t.accent)
            .when(from < at, (l) => l.bottom(-1))
            .when(from > at, (l) => l.top(-1)),
        ),
      )
      .on_mouse_move((_e, cx) => {
        const now = this.drag;
        if (!now) return;
        const over = now.kind === kind && now.machine === machine ? id : null;
        if (now.over !== over) {
          now.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const now = this.drag;
        this.drag = null;
        if (!now) return;
        if (now.kind === kind && now.machine === machine && now.over === id) {
          if (now.id === id) click(cx);
          else if (drop) drop(now.id, id);
          else reorder(kind, machine, moved(ids, now.id, id));
        }
        cx.notify();
      });
  }

  // { el, active } for a thread: its cord, or split into its worktrees when expanded.
  row(
    t,
    machine,
    g,
    { connected, git, menu, live, now, ids, width, splits, fill, nav },
  ) {
    const { thread, slots } = g,
      key = threadKey(machine, thread.slug),
      th = this.look(machine, g, live);
    const broken = !slots.length,
      open = !broken && (fill || this.expanded === key);
    const active = slots.some((s) => s.spaces.some((x) => x.active));
    const offline = connected ? null : `${machine} is not connected`;
    const note = broken
      ? "unreadable"
      : thread.state === "archiving"
        ? "archive unfinished"
        : null;
    const hint = broken
      ? (thread.error ?? "Its thread.json can't be read")
      : note
        ? `Run: thread archive ${thread.slug}`
        : (offline ?? thread.root);
    const right = note
      ? div().flex_none().text_size(12).text_color(t.blocked).child(note)
      : summary(t, th, now);
    // An open thread's title is its root.
    const home = slots[0]?.spaces[0],
      toRoot = (cx) => this.openSlot(machine, thread, slots[0], connected, cx);
    const press = (cx) => {
      this.pressed = { key, at: Date.now() };
      if (open && !home?.active) toRoot(cx);
      else if (open) {
        if (!fill) this.expand(null);
      } else this.open(machine, g, connected, cx);
      this.refreshDetails(cx, true);
    };
    const top = `thread-${key}`,
      go = (cx) => {
        if (open) toRoot(cx);
        else this.open(machine, g, connected, cx);
        this.refreshDetails(cx, true);
      };
    nav.add({
      id: top,
      parent: fill ? null : `machine-${machine ?? "local"}`,
      key,
      active,
      isOpen: open,
      go,
      ...(broken
        ? {}
        : {
            open: (cx) => {
              this.expand(key);
              this.refreshDetails(cx, true);
            },
          }),
      close: fill ? null : () => this.expand(null),
      add:
        connected && !note
          ? () => addWorktree({ machine, slug: g.thread.slug })
          : null,
    });
    const wire = (el, handle) =>
      this.drags(t, el, handle, {
        kind: "thread",
        machine,
        id: thread.slug,
        ids,
        click: press,
      }).when(!connected, (e) => e.opacity(0.55));
    const asMenu = (el) =>
      el.on_mouse_down("right", () =>
        openOverlay({
          mod: "threads-side",
          kind: "popup",
          width: 240,
          height: 201,
          props: {
            menu: "move",
            kind: "thread",
            machine,
            id: thread.slug,
            ids,
          },
        }),
      );
    if (!open && style() !== "cords" && (style() === "cards" || quiet(th))) {
      const card = style() === "cards",
        box = asMenu(
          div()
            .id(`thread-${key}`)
            .flex_none()
            .rounded(10)
            .cursor_pointer()
            .tooltip(hint),
        )
          .when(card, (e) =>
            e
              .mt(6)
              .bg(cardColor(th.hue))
              .border(1)
              .border_color(th.hue + "30"),
          )
          .hover((s) => s.bg(card ? cardColor(th.hue, 0.1) : t.hover))
          .child(
            card
              ? cardBody(t, th, active, right, width)
              : lineRow(t, th, active, right, 16),
          );
      return { active, el: nav.ring(t, top, wire(box, box)) };
    }
    if (!open) {
      const el = asMenu(
        v_flex()
          .id(`thread-${key}`)
          .flex_none()
          .px(6)
          .pt(8)
          .rounded(10)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip(hint),
      )
        .child(
          h_flex()
            .h(22)
            .px(10)
            .items_center()
            .gap(8)
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(13.5)
                .text_color(
                  th.agents.some((a) => a.mood !== "idle") || active
                    ? t.foreground
                    : t.muted,
                )
                .child(th.title),
            )
            .child(right),
        )
        .child(strand(t, th, width - 12));
      return { active, el: nav.ring(t, top, wire(el, el)) };
    }
    // The marks share a left edge, so tab 1 is in the same place on every row.
    const inner = width - 66, // a row without its cord and padding
      maxMarks = Math.min(
        Math.max(3, Math.floor((width - 190) / 22)),
        tabRoom(
          inner,
          slots.filter((s) => s.key && s.spaces.length).map((s) => s.key),
          22,
        ),
      );
    const tabs = new Map(
      slots
        .flatMap((s) => s.spaces)
        .map((s) => [
          s.id,
          marks(t, th.hue, s, splits, live.get(s.id) ?? [], maxMarks),
        ]),
    );
    const edge = Math.max(0, ...[...tabs.values()].map((m) => m?.width ?? 0));
    const crewed = home ? (live.get(home.id) ?? []) : [],
      named = home ? notes(home, crewed) : [],
      hangs = slots.length > 1 || slots[0].spaces.length > 1; // rows below them
    const homeTabs = home && tabs.get(home.id)?.el;
    const { goal, stats } = this.details[key] ?? { goal: "", stats: {} },
      room = Math.floor((width - 58 - (homeTabs ? edge + 8 : 0)) / 6.1) * 2 - 4;
    const short = goal.length < (room / 2) * 0.9,
      tall = headHeight(goal || homeTabs, short);
    const head = asMenu(
      h_flex()
        .id(`thread-${key}`)
        .relative()
        .h(tall)
        .pl(44)
        .pr(14)
        .items_start()
        .cursor_pointer()
        .tooltip(goal || hint),
    )
      .child(knot(th))
      .when(crewed.length + named.length > 0 || hangs, (e) =>
        e.child(stem(th, tall)),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(3)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(14.5)
                  .line_height("21px")
                  .font_semibold()
                  .text_color(t.foreground)
                  .child(th.title),
              )
              .when(Boolean(note), (e) => e.child(right))
              .when(connected && !note, (e) =>
                e.child(
                  h_flex()
                    .id(`add-${key}`)
                    .size(20)
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .text_color(t.dim)
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .tooltip("Add worktree")
                    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      addWorktree({ machine, slug: thread.slug });
                    })
                    .child(icon("plus", 12)),
                ),
              ),
          )
          .when(Boolean(goal || homeTabs), (e) =>
            e.child(
              h_flex()
                .gap(8)
                .items_start()
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .h(short ? 17 : 34)
                    .overflow_hidden()
                    .text_size(12.5)
                    .line_height("17px")
                    .text_color(t.muted)
                    .child(
                      goal.length > room
                        ? `${goal.slice(0, room).trimEnd()}…`
                        : goal,
                    ),
                )
                .when(Boolean(homeTabs), (el) =>
                  el.child(
                    h_flex()
                      .id(`root-tabs-${key}`)
                      .w(edge)
                      .h(17)
                      .flex_none()
                      .items_center()
                      .on_mouse_down("right", (_e, cx) => {
                        cx.stop_propagation();
                        menu(home);
                      })
                      .child(homeTabs),
                  ),
                ),
            ),
          ),
      );
    for (const a of crewed)
      nav.add({
        id: `agent-${a.address}`,
        parent: top,
        key,
        go: () => a.open(),
      });
    for (const tab of named)
      nav.add({
        id: `note-${tab.id}`,
        parent: top,
        key,
        go: () => run("tab.select", { id: tab.id }),
      });
    const mine = (id, el) => nav.ring(t, id, el);
    const twigs = slots.flatMap((slot) => {
      const label = slot.key || "root";
      if (!slot.key && slot.spaces.length < 2) return [];
      if (!slot.spaces.length)
        return [
          {
            id: `slot-${key}-${slot.key}`,
            name: label,
            shut: true,
            agents: [],
            hint: offline ?? `Open ${slot.folder}`,
            click: (_e, cx) =>
              this.openSlot(machine, thread, slot, connected, cx),
            extra: [
              div()
                .flex_none()
                .text_size(12)
                .text_color(t.dim)
                .child(
                  this.isOpening(machine, slot.folder)
                    ? "Opening…"
                    : "Not open",
                ),
            ],
          },
        ];
      return slot.spaces.flatMap((space, i) => {
        if (space === home) return []; // the title stands for it
        const agents = live.get(space.id) ?? [],
          at = slot.key ? git(space) : null,
          d = slot.key && !i ? stats[slot.key] : null;
        const odd =
          at && at.branch !== `threads/${thread.slug}/${slot.key}`
            ? at.branch
            : null;
        const name = i ? `${label} (${i + 1})` : label,
          changed = d && (d.add || d.del),
          counts = style() === "cords"; // the other styles leave them to the tooltip
        const small = (text) => div().flex_none().child(text);
        const under = [
          odd && div().min_w(0).truncate().tooltip(odd).child(odd),
          counts && changed && quietDiff(d),
          counts && at?.ahead > 0 && small(`↑${at.ahead}`),
          counts && at?.behind > 0 && small(`↓${at.behind}`),
        ].filter(Boolean);
        return {
          id: `space-${space.id}`,
          name,
          active: space.active,
          agents,
          named: notes(space, agents),
          notes: notes(space, agents).map((tab) =>
            nav.ring(t, `note-${tab.id}`, noteRow(t, space, tab, splits)),
          ),
          hint: [slot.folder, at?.branch, changed && `+${d.add} −${d.del}`]
            .filter(Boolean)
            .join(" · "),
          click: () => run("space.select", { id: space.id }),
          menu: () => menu(space),
          under,
          extra: [
            ...(edge
              ? [
                  h_flex()
                    .w(edge)
                    .flex_none()
                    .children([tabs.get(space.id)?.el].filter(Boolean)),
                ]
              : []),
          ],
        };
      });
    });
    for (const r of twigs) {
      nav.add({
        id: r.id,
        parent: top,
        key,
        active: r.active,
        go: (cx) => r.click(null, cx),
      });
      for (const a of r.agents)
        nav.add({
          id: `agent-${a.address}`,
          parent: top,
          key,
          go: () => a.open(),
        });
      for (const tab of r.named ?? [])
        nav.add({
          id: `note-${tab.id}`,
          parent: top,
          key,
          go: () => run("tab.select", { id: tab.id }),
        });
    }
    const drawn = twigs.map((r, i) =>
      twig(t, th, r, i === twigs.length - 1, now, mine),
    );
    return {
      active,
      el: nav.ring(
        t,
        top,
        wire(
          v_flex()
            .flex_none()
            .my(4)
            .pt(12)
            .pb(8)
            .rounded(12)
            .bg(cardColor(th.hue, home?.active ? 0.12 : undefined))
            .when(style() === "cards", (e) =>
              e
                .mt(6)
                .mb(0)
                .rounded(10)
                .border(1)
                .border_color(th.hue + "60"),
            )
            .when(Boolean(fill), (e) => e.flex_1().min_h(0).mt(4).mb(0)),
          head,
        )
          .child(head)
          .when(crewed.length > 0, (e) =>
            e.child(crew(t, th, crewed, now, !named.length && !hangs, mine)),
          )
          .children(
            named.map((tab) =>
              h_flex()
                .relative()
                .flex_none()
                .pl(38)
                .pr(8)
                .child(cord(th, NOTE))
                .child(
                  mine(
                    `note-${tab.id}`,
                    noteRow(t, home, tab, splits).flex_1(),
                  ),
                ),
            ),
          )
          .children(
            fill
              ? [
                  v_flex()
                    .id("focus-body")
                    .flex_1()
                    .min_h(0)
                    .overflow_y_scrollbar()
                    .children(drawn),
                ]
              : drawn,
          ),
        th.hue,
      ),
    };
  }

  // The folded sidebar: one letter per thread.
  mark(t, machine, g, connected, live) {
    const th = this.look(machine, g, live),
      need = th.agents.some((a) => a.mood === "blocked");
    const active = g.slots.some((s) => s.spaces.some((x) => x.active));
    const title = g.thread.title ?? g.thread.slug;
    return {
      active,
      el: h_flex()
        .flex_none()
        .justify_center()
        .child(
          h_flex()
            .id(`thread-${threadKey(machine, g.thread.slug)}`)
            .w(32)
            .h(26)
            .flex_none()
            .items_center()
            .justify_center()
            .rounded(6)
            .cursor_pointer()
            .when(active, (el) => el.bg(t.selected))
            .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
            .when(!connected, (el) => el.opacity(0.55))
            .tooltip(title)
            .on_click((_e, cx) => this.open(machine, g, connected, cx))
            .child(
              h_flex()
                .size(18)
                .rounded(5)
                .border(need ? 2 : 1)
                .border_color(need ? RED : th.hue + (active ? "" : "99"))
                .items_center()
                .justify_center()
                .text_size(10.5)
                .text_color(active ? t.foreground : t.muted)
                .child([...title][0]?.toUpperCase() ?? "?"),
            ),
        ),
    };
  }

  // Spaces of no thread: a grey box without a cord, so it can't be taken for one.
  scratch(t, machine, mine, live, nav, { splits, menu, width, branch }) {
    const name = machine ?? "",
      folded = this.othersFolded.has(name),
      fold = () => this.foldOthers(name),
      id = `others-${name}`,
      last = mine.find((s) => s.id === this.last[id]) ?? mine[0];
    // As on a thread: into the space last used.
    const go = () => {
      if (folded) fold();
      if (last) run("space.select", { id: last.id });
    };
    const look = layoutOptions().scratch_look ?? "tray",
      tiles = look === "tiles",
      agents = mine.flatMap((s) => live.get(s.id) ?? []);
    nav.add({
      id,
      isOpen: !folded,
      open: fold,
      close: fold,
      go,
      stays: !last,
      add: (cx) => newScratch(machine, cx),
    });
    const add = h_flex()
      .id(`others-add-${name}`)
      .size(20)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("New space")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        newScratch(machine, cx);
      })
      .child(icon("plus", 12));
    const head = h_flex()
      .id(id)
      .h(30)
      .pl(12)
      .pr(9)
      .gap(7)
      .flex_none()
      .items_center()
      .rounded(8)
      .text_size(12)
      .text_color(t.dim)
      .cursor_pointer()
      .tooltip("Spaces that belong to no thread")
      .on_click((_e, cx) => {
        if (folded || (last && !mine.some((s) => s.active))) go();
        else fold();
        cx.notify();
      })
      .child(div().flex_1().font_medium().child("Spaces"))
      .when(folded, (el) =>
        el
          .children(most(agents, 4).map((a) => little(a, t)))
          .child(div().child(String(mine.length))),
      )
      .child(add);
    const ids = mine.map((s) => s.id),
      drop = (from, over) =>
        run("space.move", {
          id: from,
          index: spaces().findIndex((s) => s.id === over) + 1,
        });
    const each = Math.floor((width - 16 - 6) / 2);
    const items = folded
      ? []
      : mine.map((space) => {
          const own = live.get(space.id) ?? [],
            sid = `space-${space.id}`,
            m = marks(t, GREY, space, splits, own, tiles ? 3 : 4)?.el,
            go = () => run("space.select", { id: space.id });
          nav.add({ id: sid, parent: id, active: space.active, go });
          const faces = most(own, tiles ? 2 : 3).map((a) =>
            div()
              .id(`face-${a.address}`)
              .flex_none()
              .tooltip(a.title)
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                a.open();
              })
              .child(little(a, t)),
          );
          const label = div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(13)
            .text_color(space.active ? t.foreground : t.muted)
            .child(space.name);
          const el = (
            tiles
              ? v_flex()
                  .w(each)
                  .h(52)
                  .px(9)
                  .py(6)
                  .justify_between()
                  .bg(GREY + (space.active ? "30" : "17"))
                  .child(h_flex().w_full().child(label))
                  .child(
                    h_flex()
                      .w_full()
                      .h(18)
                      .gap(6)
                      .items_center()
                      .child(h_flex().flex_1().gap(5).children(faces))
                      .children([m].filter(Boolean)),
                  )
              : h_flex()
                  .h(30)
                  .px(8)
                  .gap(8)
                  .items_center()
                  .when(space.active, (e) => e.bg(GREY + "30"))
                  .child(icon("terminal", 13).text_color(t.dim))
                  .child(label)
                  .children(faces)
                  .children([m].filter(Boolean))
          )
            .id(sid)
            .flex_none()
            .rounded(7)
            .cursor_pointer()
            .hover((s) => s.bg(GREY + "26"))
            .tooltip([space.folder, branch(space)].filter(Boolean).join(" · "))
            .on_mouse_down("right", (_e, cx) => {
              cx.stop_propagation();
              menu(space);
            });
          return nav.ring(
            t,
            sid,
            this.drags(t, el, el, {
              kind: "space",
              machine,
              id: space.id,
              ids,
              click: go,
              drop,
            }),
          );
        });
    const box = v_flex()
      .flex_none()
      .mt(style() === "cards" ? 12 : 16)
      .rounded(10)
      .child(head)
      .when(items.length > 0, (e) =>
        e.child(
          (tiles
            ? h_flex().flex_wrap().gap(6).px(8).pb(8)
            : v_flex().px(4).pb(5)
          ).children(items),
        ),
      );
    return {
      active: mine.some((s) => s.active),
      el: nav.ring(
        t,
        id,
        look === "dashed"
          ? box
              .border(1)
              .border_dashed()
              .border_color(GREY + "66")
          : box.bg(cardColor(GREY, 0.06)),
        GREY,
      ),
    };
  }
}
