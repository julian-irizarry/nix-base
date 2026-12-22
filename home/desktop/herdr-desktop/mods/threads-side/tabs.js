// A space's tabs as marks: each is a tiny map of its splits, red or green where an agent wants you.
import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, run } from "herdr";
import { cells, few } from "./model.js";
import { GREEN, RED } from "./puppet.js";

const W = 18,
  H = 12,
  AGAIN = 15000;
export const NOTE = 26;
// Mods aren't told where splits are, so this reads the core's own layout document (never writes it).
const ASK = `printf '%s\\n' "$1" | hc connect`;

export class Splits {
  constructor() {
    this.at = {}; // tab id -> [{ pane, x, y, w, h }], each 0 to 1
    this.docs = {}; // machine -> the last reply
    this.panes = new Map(); // tab id -> its panes, as of this drawing: each panes() copies every one
  }

  // When panes came, went or moved; a dragged border says nothing, so also now and then in front.
  // Only machines (of `ready`) that have a split tab: one pane needs no map.
  check(ready, sp, ps, front, cx) {
    const count = new Map();
    for (const p of ps) count.set(p.tab, (count.get(p.tab) ?? 0) + 1);
    const names = [
      ...new Set(
        sp
          .filter((s) => s.tabs.some((tab) => count.get(tab.id) > 1))
          .map((s) => s.machine ?? null),
      ),
    ].filter((m) => ready.includes(m));
    if (this.busy || !names.length) return;
    const sign = JSON.stringify([
        names,
        ps.filter((p) => count.get(p.tab) > 1).map((p) => [p.tab, p.pane]),
      ]),
      now = Date.now();
    if (sign === this.sign && !(front && now - this.asked > AGAIN)) return;
    this.sign = sign;
    this.asked = now;
    this.busy = true;
    cx.spawn(async (cx) => {
      const before = JSON.stringify(this.docs);
      await Promise.all(
        names.map(async (on) => {
          try {
            const ask = JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "doc.get",
              params: { name: "herdr-app", ...(on ? { on } : {}) },
            });
            const spaces = JSON.parse(
              (await exec("sh", ["-c", ASK, "sh", ask], { timeout: 5000 }))
                .stdout,
            ).result.value.spaces;
            this.docs[on ?? ""] = spaces.flatMap((s) =>
              s.tabs.map((tab) => [
                on ? `${on}/` : "",
                tab.id,
                cells(tab.root),
              ]),
            );
          } catch {} // keep the last map; without one the splits are drawn as equal columns
        }),
      );
      this.busy = false;
      if (JSON.stringify(this.docs) === before) return;
      this.at = Object.fromEntries(
        Object.values(this.docs)
          .flat()
          .map(([pre, id, list]) => [
            pre + id,
            list.map((c) => ({ ...c, pane: pre + c.pane })),
          ]),
      );
      cx.notify();
    });
  }

  // Only a map that names exactly the panes there are.
  of(tab, own) {
    const map = this.at[tab.id];
    if (
      map?.length === own.length &&
      map.every((c) => own.some((p) => p.pane === c.pane))
    )
      return map;
    return own.map((p, i) => ({
      pane: p.pane,
      x: i / own.length,
      y: 0,
      w: 1 / own.length,
      h: 1,
    }));
  }
}

const base = (path) => (path ?? "").split("/").filter(Boolean).at(-1) ?? "";
const what = (p, agent) =>
  p.name ||
  agent?.title ||
  [p.program?.name ?? p.title, base(p.cwd)].filter(Boolean).join(" in ");
const shownTabs = (space) =>
  space.tabs.filter((tab) => tab.active || !tab.settled);

function mark(t, hue, space, tab, own, map, agents) {
  const here = space.active && tab.active,
    title = tab.named ? tab.name : `Tab ${tab.index}`;
  const stop = (_e, cx) => cx.stop_propagation();
  return div()
    .id(`tab-${tab.id}`)
    .relative()
    .w(W + 4)
    .h(26)
    .flex_none()
    .rounded(4)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      run("tab.select", { id: tab.id });
    })
    .children(
      map.map((c) => {
        const p = own.find((x) => x.pane === c.pane),
          agent = agents.find((a) => a.pane === c.pane);
        const loud =
          agent?.mood === "blocked"
            ? RED
            : agent?.mood === "done"
              ? GREEN
              : null;
        const left = Math.round(c.x * (W + 1)),
          top = Math.round(c.y * (H + 1));
        return div()
          .id(`split-${c.pane}`)
          .absolute()
          .left(2 + left)
          .top(7 + top)
          .rounded(1.5)
          .w(Math.max(2, Math.round((c.x + c.w) * (W + 1)) - left - 1))
          .h(Math.max(2, Math.round((c.y + c.h) * (H + 1)) - top - 1))
          .bg(loud ?? (tab.active ? hue : t.muted))
          .opacity(
            loud
              ? 1
              : here
                ? p.focused || own.length === 1
                  ? 1
                  : 0.5
                : tab.active
                  ? 0.5
                  : 0.35,
          )
          .tooltip(`${title} · ${what(p, agent)}`)
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            run("pane.focus", { pane: c.pane });
          });
      }),
    );
}

// { el, width } with at most `max` marks, or null for a space that is one tab with one pane.
export function marks(t, hue, space, splits, agents, max) {
  const tabs = shownTabs(space)
    .map((tab) => ({
      tab,
      active: tab.active,
      own: splits.panes.get(tab.id) ?? [],
      loud: agents.some(
        (a) => a.tab === tab.id && (a.mood === "blocked" || a.mood === "done"),
      ),
    }))
    .filter((x) => x.own.length);
  if (tabs.length < 2 && !(tabs[0]?.own.length > 1)) return null;
  const shown = few(tabs, max),
    more = tabs.length - shown.length;
  return {
    width: shown.length * (W + 4) + (more > 0 ? 22 : 0),
    el: h_flex()
      .flex_none()
      .items_center()
      .children(
        shown.map((x) =>
          mark(t, hue, space, x.tab, x.own, splits.of(x.tab, x.own), agents),
        ),
      )
      .when(more > 0, (el) =>
        el.child(
          div()
            .flex_none()
            .pl(2)
            .text_size(11)
            .text_color(t.dim)
            .child(`+${more}`),
        ),
      ),
  };
}

// Tabs worth a line of their own: named by the person, with no agent to speak for them.
export const notes = (space, agents) =>
  space.tabs.length < 2
    ? []
    : shownTabs(space).filter(
        (tab) => tab.named && !agents.some((a) => a.tab === tab.id),
      );

export function noteRow(t, space, tab, splits) {
  const program = splits.panes.get(tab.id)?.[0]?.program,
    on = space.active && tab.active;
  return h_flex()
    .id(`note-${tab.id}`)
    .h(NOTE)
    .px(6)
    .gap(8)
    .items_center()
    .rounded(6)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .tooltip(program ? `${tab.name} · ${program.name}` : tab.name)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      run("tab.select", { id: tab.id });
    })
    .child(
      h_flex()
        .w(32.7)
        .flex_none()
        .justify_center()
        .when(Boolean(program?.icon), (el) =>
          el.child(
            program.tint
              ? svg(program.icon).size(13).text_color(t.dim)
              : image(program.icon).size(13),
          ),
        ),
    )
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(12.5)
        .text_color(on ? t.foreground : t.muted)
        .child(tab.name),
    );
}
