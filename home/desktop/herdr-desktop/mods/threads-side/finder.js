// Mission control's other view: everything open, laid out at once and narrowed as you type.
import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { panes, run, spaces } from "herdr";
import { icon } from "./menus.js";
import { age, pack, sift } from "./model.js";
import { GREEN, RED, stillPuppet } from "./puppet.js";

const GREY = "#8b91a0",
  ROW = 27,
  HEAD = 36,
  PAD = 10,
  GAP = 14,
  COL = 300;
const base = (path) => (path ?? "").split("/").filter(Boolean).at(-1) ?? "";

// What runs in a space: its agents, then its tabs' other panes.
function inside(space, agents, all) {
  const bots = agents.map((a) => ({
    key: `agent-${a.address}`,
    kind: "agent",
    pick: true,
    text: a.title,
    agent: a,
    machine: space.machine,
    also: [
      a.program?.name,
      space.tabs.find((tab) => tab.id === a.tab && tab.named)?.name,
    ],
    go: () => a.open(),
  }));
  const tabs = space.tabs.flatMap((tab) => {
    const own = all.get(tab.id) ?? [],
      rest = own.filter((p) => !agents.some((a) => a.pane === p.pane));
    if (
      !rest.length ||
      (space.tabs.length === 1 && own.length === 1 && !tab.named)
    )
      return [];
    const place = base(rest[0].cwd),
      names = [
        ...new Set(rest.map((p) => p.name || p.program?.name || p.title)),
      ].join(" + ");
    return [
      {
        key: `tab-${tab.id}`,
        kind: "tab",
        pick: true,
        machine: space.machine,
        tail: !tab.named && space.tabs.length > 1 ? String(tab.index) : null,
        text: tab.named
          ? tab.name
          : place && place !== base(space.folder)
            ? `${names} in ${place}`
            : names,
        also: rest.flatMap((p) => [p.program?.name, p.title]),
        go: () =>
          rest.length === own.length
            ? run("tab.select", { id: tab.id })
            : run("pane.focus", { pane: rest[0].pane }),
      },
    ];
  });
  return [...bots, ...tabs];
}

const height = (node) =>
  HEAD + PAD + rows(node).reduce((sum, r) => sum + r.h, 0);
// A block's lines: a space, an agent, or its tabs side by side (about three to a line).
function rows(block) {
  const out = [];
  for (const n of block.kids) {
    out.push({ h: ROW, node: n });
    for (const k of n.kids.filter((k) => k.kind === "agent"))
      out.push({ h: ROW, node: k });
    const tabs = n.kids.filter((k) => k.kind === "tab");
    if (tabs.length) out.push({ h: ROW * Math.ceil(tabs.length / 3), tabs });
  }
  return out;
}

export class Finder {
  constructor(owner) {
    this.owner = owner; // the Switcher: entries(), store, at, confirm, online()
    this.scrolls = Array.from({ length: 6 }, () => ScrollHandle.new());
  }

  blocks(entries, live, archived) {
    const all = Map.groupBy(panes(), (p) => p.tab),
      used = new Set(
        entries.flatMap((e) =>
          e.g.slots.flatMap((s) => s.spaces.map((x) => x.id)),
        ),
      ),
      store = this.owner.store;
    const spot = (s, text, also) => ({
      key: `space-${s.id}`,
      kind: "space",
      pick: true,
      text,
      space: s,
      machine: s.machine,
      also: [s.branch, ...also],
      kids: inside(s, live.get(s.id) ?? [], all),
      go: () => run("space.select", { id: s.id }),
    });
    const rank = (e) =>
      ["blocked", "done", "ready", "working"].findIndex((m) =>
        e.moods.includes(m),
      ) >>> 0;
    const threads = entries
      .filter((e) => !e.archived)
      .sort((a, b) => rank(a) - rank(b) || b.touched - a.touched)
      .map((e) => ({
        key: e.key,
        kind: "thread",
        pick: true,
        text: e.title,
        also: [e.slug, e.machine, e.goal],
        e,
        machine: e.machine,
        kids: e.g.slots.flatMap((slot) =>
          slot.spaces.length
            ? slot.spaces.map((s, i) =>
                spot(s, `${slot.key || "root"}${i ? ` ${i + 1}` : ""}`, [
                  s.named && s.name !== slot.key && s.name !== e.title
                    ? s.name
                    : null,
                ]),
              )
            : [
                {
                  key: `slot-${e.key}-${slot.key}`,
                  kind: "space",
                  pick: true,
                  text: slot.key || "root",
                  shut: true,
                  machine: e.machine,
                  kids: [],
                  go: (cx) =>
                    store.openSlot(e.machine, e.g.thread, slot, true, cx),
                },
              ],
        ),
      }));
    const loose = Map.groupBy(
      spaces().filter((s) => !used.has(s.id)),
      (s) => s.machine ?? null,
    );
    const others = [...loose].map(([machine, list]) => ({
      key: `spaces-${machine ?? ""}`,
      title: "Spaces",
      machine,
      kids: list.map((s) => spot(s, s.name, [machine, base(s.folder)])),
    }));
    const old = archived
      ? entries
          .filter((e) => e.archived)
          .sort((a, b) => b.touched - a.touched)
          .map((e) => ({
            key: e.key,
            kind: "archived",
            pick: true,
            text: e.title,
            also: [e.slug, e.goal],
            e,
            machine: e.machine,
            kids: [],
          }))
      : [];
    return [
      ...threads,
      ...others,
      ...(old.length
        ? [
            {
              key: "archived",
              title: "Archived",
              old: true,
              machine: null,
              kids: old,
            },
          ]
        : []),
    ];
  }

  // { cols: [[{ block, at }]], items: per column [{ node, y, n }], all, best }
  view(q, entries, live, archived) {
    const top = (n) => Math.max(n.score, ...n.kids.map(top));
    let blocks = sift(q, this.blocks(entries, live, archived));
    if (q)
      blocks = blocks
        .map((b) => [top(b), b])
        .sort((a, b) => b[0] - a[0])
        .map((x) => x[1]);
    const wide = (this.owner.size?.width ?? 1400) - 56,
      n = Math.max(1, Math.min(6, Math.floor((wide + 16) / (COL + 16))));
    const cols = pack(blocks.map(height), n, GAP).map((c) =>
      c.map(([i, y]) => ({ block: blocks[i], y })),
    );
    const items = cols.map((c) =>
      c.flatMap(({ block, y }, n) => {
        const out = block.hit ? [{ node: block, y, n }] : [];
        let at = y + HEAD;
        for (const r of rows(block)) {
          for (const node of r.tabs ?? [r.node])
            if (node.hit) out.push({ node, y: at, n });
          at += r.h;
        }
        return out;
      }),
    );
    const all = items.flat().map((i) => i.node);
    return {
      cols,
      items,
      all,
      best: q
        ? all.reduce((a, b) => (b.score > (a?.score ?? 0) ? b : a), null)?.key
        : items[0]?.[0]?.node.key,
    };
  }

  // Up and down follow a column; left and right go to what is level with you in the next one.
  step(v, on, dx, dy) {
    const c = v.items.findIndex((list) => list.some((i) => i.node.key === on)),
      list = v.items[c];
    if (!list) return null;
    const i = list.findIndex((x) => x.node.key === on);
    let to = c,
      next = list[i + dy];
    if (dx) {
      const open = v.items.map((l, k) => k).filter((k) => v.items[k].length);
      to = open[(open.indexOf(c) + dx + open.length) % open.length];
      next = v.items[to].reduce((a, b) =>
        Math.abs(b.y - list[i].y) < Math.abs(a.y - list[i].y) ? b : a,
      );
    }
    if (next) this.scrolls[to]?.scroll_to_item(next.n);
    return next?.node.key ?? null;
  }

  // The letters you typed stand out; a line that is only there for what's under it is dim.
  label(t, node, size, color) {
    const parts = [],
      marks = new Set(node.marks);
    [...node.text].reduce((at, ch) => {
      const on = marks.has(at),
        last = parts.at(-1);
      if (last?.on === on) last.text += ch;
      else parts.push({ on, text: ch });
      return at + ch.length;
    }, 0);
    const el = div()
      .min_w(0)
      .text_size(size)
      .text_color(node.hit ? color : t.dim);
    if (parts.length < 2 && !parts[0]?.on)
      return el.truncate().child(node.text);
    return h_flex()
      .min_w(0)
      .overflow_hidden()
      .text_size(size)
      .text_color(color)
      .children(
        parts.map((p) =>
          div()
            .flex_none()
            .whitespace_nowrap()
            .when(p.on, (x) => x.text_color(t.accent).font_semibold())
            .child(p.text),
        ),
      );
  }

  // One thing you can go to.
  item(t, node, on, el) {
    return el
      .id(`find-${node.key}`)
      .rounded(7)
      .border(1.5)
      .border_color(on ? t.accent : "#00000000")
      .when(on, (e) => e.bg(t.selected))
      .when(node.hit, (e) =>
        e
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.owner.pick(node, cx);
          }),
      )
      .when(!this.owner.online(node.machine), (e) => e.opacity(0.55));
  }

  row(t, node, on, now) {
    const a = node.agent,
      line = h_flex().h(ROW).flex_none().px(7).gap(8).items_center();
    const side = (text, color) =>
      div()
        .flex_none()
        .max_w(150)
        .truncate()
        .text_size(11.5)
        .text_color(color ?? t.dim)
        .child(text);
    const note =
      node.note && !(a && node.note === a.program?.name) ? node.note : null;
    if (a) {
      const [text, color] =
        a.mood === "blocked"
          ? ["Needs you", RED]
          : a.mood === "done"
            ? ["Done", GREEN]
            : a.mood === "ready"
              ? ["Your turn", t.muted]
              : [a.since ? age(now - a.since) : "", t.dim];
      return this.item(t, node, on, line.ml(10))
        .child(
          h_flex()
            .w(30)
            .flex_none()
            .justify_center()
            .child(stillPuppet(a, 12.5)),
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .child(
              this.label(
                t,
                node,
                13,
                a.mood === "blocked"
                  ? t.foreground
                  : a.mood === "idle"
                    ? t.dim
                    : t.muted,
              ),
            ),
        )
        .child(side(text, color));
    }
    const sure = this.owner.confirm === node.key;
    return this.item(t, node, on, line)
      .child(
        icon(
          node.kind === "archived"
            ? "archive"
            : node.space && !node.inThread
              ? "terminal"
              : "git-branch",
          12,
        ).text_color(t.dim),
      )
      .child(
        div()
          .flex_1()
          .min_w(0)
          .child(
            this.label(
              t,
              node,
              13.5,
              node.shut || node.kind === "archived" ? t.muted : t.foreground,
            ),
          ),
      )
      .when(Boolean(sure || note || node.shut), (el) =>
        el.child(
          side(
            sure ? "Enter again to restore" : (note ?? "not open"),
            sure ? t.accent : null,
          ),
        ),
      );
  }

  block(t, node, on, now) {
    const hue = node.e && !node.old ? node.e.hue : GREY,
      m = node.machine;
    const head = h_flex()
      .h(HEAD - 6)
      .flex_none()
      .px(7)
      .gap(9)
      .items_center();
    const place = m
      ? h_flex()
          .flex_none()
          .gap(5)
          .items_center()
          .text_size(11.5)
          .text_color(t.dim)
          .child(icon("server", 11))
          .child(m)
      : null;
    const title = node.title
      ? head.child(
          div()
            .flex_1()
            .text_size(12.5)
            .font_medium()
            .text_color(t.dim)
            .child(node.title),
        )
      : this.item(t, node, node.key === on, head)
          .child(div().size(9).flex_none().rounded_full().bg(hue))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .font_semibold()
              .child(this.label(t, node, 15, t.foreground)),
          );
    return v_flex()
      .flex_none()
      .px(6)
      .pt(6)
      .pb(PAD - 2)
      .rounded(12)
      .bg(hue + "17")
      .child(title.children([place].filter(Boolean)))
      .children(
        rows(node).map((r) =>
          r.tabs
            ? h_flex()
                .flex_none()
                .flex_wrap()
                .pl(26)
                .pr(6)
                .gap(4)
                .py(2)
                .children(
                  r.tabs.map((tab) =>
                    this.item(
                      t,
                      tab,
                      tab.key === on,
                      h_flex()
                        .h(ROW - 5)
                        .max_w(230)
                        .px(7)
                        .gap(5)
                        .items_center()
                        .bg(hue + "14"),
                    )
                      .child(this.label(t, tab, 12, t.muted))
                      .when(Boolean(tab.tail), (el) =>
                        el.child(
                          div()
                            .flex_none()
                            .text_size(10.5)
                            .text_color(t.dim)
                            .child(tab.tail),
                        ),
                      ),
                  ),
                )
            : this.row(
                t,
                { ...r.node, inThread: Boolean(node.e) },
                r.node.key === on,
                now,
              ),
        ),
      );
  }

  render(t, v, on, now) {
    return h_flex()
      .flex_1()
      .min_h(0)
      .gap(16)
      .items_start()
      .children(
        v.cols.map((c, i) =>
          v_flex()
            .id(`find-col-${i}`)
            .flex_basis(0)
            .flex_grow(1)
            .min_w(0)
            .max_w(440)
            .h_full()
            .min_h(0)
            .gap(GAP)
            .overflow_y_scrollbar()
            .mode("hover")
            .track_scroll(this.scrolls[i])
            .children(c.map(({ block }) => this.block(t, block, on, now))),
        ),
      );
  }
}
