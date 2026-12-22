// How a thread looks: a colored cord with its agents on it, and the open one split into its worktrees.
import { div, image, svg, PathBuilder } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { layoutOptions, window as appWindow } from "herdr";
import { age, most } from "./model.js";
import { calmPuppet, puppet, GREEN, RED } from "./puppet.js";
import { NOTE } from "./tabs.js";

export const HUES = [
  "#e2b84b",
  "#7c9bff",
  "#d58be0",
  "#4cc3ae",
  "#a8c66c",
  "#e58aa0",
  "#6cc3e8",
  "#b9a5f5",
];
export const HUE_NAMES = [
  "Gold",
  "Blue",
  "Violet",
  "Teal",
  "Green",
  "Pink",
  "Sky",
  "Lavender",
];
// lively (smooth), efficient (small, in place, in steps) or circles (rings on closed threads, smooth in the open one).
// Even one `.loop` costs about four times what a spinner does, so efficient has none and circles only in the open thread.
const look = () => layoutOptions().motion ?? "circles";
// Smooth only while Herdr has the focus; beside another window, agents step.
const front = () => appWindow()?.active !== false;
export const smooth = () => look() === "lively" && front();
const smoothOpen = () => look() !== "efficient" && front();
const line = (w, color, draw) => {
  const p = PathBuilder.stroke(w);
  draw(p);
  return window
    .paint_path(p.build(), color)
    .absolute()
    .left(0)
    .top(0)
    .size_full();
};
const of = (th, mood) => th.agents.filter((a) => a.mood === mood);
export const style = () => layoutOptions().closed ?? "cords";
export const quiet = (th) => th.agents.every((a) => a.mood === "idle");
const since = (a, now) => (a.since ? age(now - a.since) : "");

// An agent: its icon in a ring that says how it is.
export function bead(a, size, t, back) {
  const icon = a.program?.icon,
    at = Math.round(size * 0.54);
  const dot = h_flex()
    .relative()
    .size(size)
    .flex_none()
    .rounded_full()
    .items_center()
    .justify_center()
    .bg(back)
    .child(
      !icon
        ? div()
            .size(at / 2)
            .rounded_full()
            .bg(t.muted)
        : a.program.tint
          ? svg(icon).size(at).flex_none().text_color(t.foreground)
          : image(icon).size(at).flex_none(),
    );
  const halo = () =>
    div()
      .absolute()
      .left(-5)
      .top(-5)
      .size(size + 6)
      .rounded_full()
      .border(2)
      .border_color(RED);
  if (a.mood === "working")
    return dot.child(
      svg("mods/workspace-chrome/spinner.svg")
        .absolute()
        .left(0)
        .top(0)
        .size(size)
        .text_color(t.foreground)
        .spin(1400),
    );
  if (a.mood === "blocked")
    return dot
      .border(2)
      .border_color(RED)
      .child(
        smooth() && !a.settled
          ? halo().loop("opacity", { from: 0.1, to: 0.8, period: 1100 })
          : halo().opacity(0.45),
      );
  if (a.mood === "done") return dot.border(2).border_color(GREEN);
  return dot
    .border(1)
    .border_color(a.mood === "ready" ? t.muted : t.dim)
    .when(a.mood === "idle", (el) => el.opacity(0.55));
}

export const pill = (text) =>
  h_flex()
    .h(20)
    .px(8)
    .rounded_full()
    .bg(RED)
    .items_center()
    .flex_none()
    .text_size(12)
    .font_medium()
    .text_color("#160a05")
    .child(text);

// "Needs you 4m", "1 working", "Your turn", or how long it has been quiet.
export function summary(t, th, now) {
  const need = of(th, "blocked"),
    say = div().flex_none().text_size(12).text_color(t.dim);
  if (need.length)
    return pill(
      need.length > 1
        ? `${need.length} need you`
        : `Needs you ${since(need[0], now)}`.trim(),
    );
  if (
    of(th, "ready").length &&
    !of(th, "working").length &&
    !of(th, "done").length
  )
    return say.text_color(t.muted).child("Your turn");
  const parts = [
    [of(th, "working").length, "working"],
    [of(th, "done").length, "done"],
  ]
    .filter((p) => p[0])
    .map(([n, w]) => `${n} ${w}`);
  return say.child(
    parts.join(", ") || (th.touched ? age(now - th.touched) : ""),
  );
}

// The still wave across `w` pixels, and its height at x (solved from the curve).
const X0 = 16;
const wave = (w) => ({ x1: w * 0.96, c1: w * 0.35, c2: w * 0.7 });
function heightAt(x, w, amp) {
  const { x1, c1, c2 } = wave(w);
  let lo = 0,
    hi = 1,
    s = 0.5;
  for (let i = 0; i < 20; i++) {
    s = (lo + hi) / 2;
    const r = 1 - s;
    if (X0 * r ** 3 + 3 * c1 * s * r * r + 3 * c2 * s * s * r + x1 * s ** 3 < x)
      lo = s;
    else hi = s;
  }
  return 3 * amp * s * (1 - s) * (1 - 2 * s);
}

const CALM = 14;
export const little = (a, t) =>
  look() === "circles" ? bead(a, 22, t, t.chrome) : calmPuppet(a, CALM);
const dot = (hue, left, top, size) =>
  div().absolute().left(left).top(top).size(size).rounded_full().bg(hue);

// A quiet thread in one line: its dot, its title, its sleeping agents. `x`: where the title starts.
export function lineRow(t, th, active, right, x) {
  return h_flex()
    .relative()
    .h(34)
    .pl(x)
    .pr(10)
    .gap(8)
    .items_center()
    .child(dot(th.hue + (active ? "" : "aa"), x - 14, 14, 7))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(13.5)
        .text_color(active ? t.foreground : t.muted)
        .child(th.title),
    )
    .children(most(th.agents, 4).map((a) => little(a, t)))
    .child(right);
}

// A thread in a card: its title over its whole cord.
export function cardBody(t, th, active, right, w) {
  return div()
    .pt(7)
    .px(5)
    .child(
      h_flex()
        .h(22)
        .px(10)
        .gap(8)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(13.5)
            .text_color(active || !quiet(th) ? t.foreground : t.muted)
            .child(th.title),
        )
        .child(right),
    )
    .child(strand(t, th, w - 12));
}

// An agent on a scratch space's row, in the look the threads have.
export const small = (a, size, t) =>
  look() === "efficient"
    ? calmPuppet(a, size * 0.6)
    : bead(a, size, t, t.chrome);

// Nobody there: a bead for the root and each worktree, filled when it's open.
function beads(t, th, w) {
  const MID = 17,
    all = th.trees ?? [],
    shown = all.slice(0, Math.max(1, Math.floor((w - 60) / 26)));
  return div()
    .relative()
    .h(39)
    .child(
      div()
        .absolute()
        .left(0)
        .right(0)
        .top(0)
        .h(34)
        .child(
          line(1.5, th.hue + "55", (p) =>
            p.move_to(X0, MID).line_to(w * 0.96, MID),
          ),
        ),
    )
    .children(
      shown.map((open, i) =>
        div()
          .absolute()
          .left(38 + i * 26)
          .top(MID - 4)
          .size(8)
          .rounded_full()
          .bg(open ? th.hue : t.chrome)
          .when(open, (el) => el.opacity(0.8))
          .when(!open, (el) => el.border(1.5).border_color(th.hue + "99")),
      ),
    );
}

// A closed thread's cord, `w` wide.
export function strand(t, th, w) {
  if (!th.agents.length) return beads(t, th, w);
  const still = quiet(th),
    amp = still ? 2 : 14,
    { x1, c1, c2 } = wave(w);
  const cord = (mid, h) =>
    div()
      .absolute()
      .left(0)
      .right(0)
      .top(0)
      .h(h)
      .child(
        line(still ? 1.5 : 2.5, still ? th.hue + "66" : th.hue, (p) =>
          p
            .move_to(X0, mid)
            .cubic_bezier_to(x1, mid, c1, mid + amp, c2, mid - amp),
        ),
      );
  if (look() === "circles")
    return div()
      .relative()
      .h(39)
      .child(cord(17, 34))
      .child(
        h_flex()
          .absolute()
          .left(34)
          .top(4)
          .gap(12)
          .children(
            most(th.agents, Math.max(1, Math.floor((w - 50) / 38))).map((a) =>
              bead(a, 26, t, t.chrome),
            ),
          ),
      );
  if (look() === "efficient")
    return div()
      .relative()
      .h(39)
      .child(cord(17, 34))
      .child(
        h_flex()
          .absolute()
          .left(34)
          .top(17 - CALM / 2)
          .gap(14)
          .children(
            most(
              th.agents,
              Math.max(1, Math.floor((w - 50) / (CALM * 1.6 + 14))),
            ).map((a) => calmPuppet(a, CALM)),
          ),
      );
  const MID = 33,
    h = 20,
    cw = h * 1.6,
    shown = most(th.agents, Math.max(1, Math.floor((x1 - X0) / (cw + 8)))),
    slot = (x1 - X0) / shown.length;
  const feet = (left) => MID + heightAt(left + cw / 2, w, amp) - h;
  return div()
    .relative()
    .h(46)
    .child(cord(MID, 46))
    .children(
      shown.map((a, i) => {
        const mid = X0 + slot * (i + 0.5) - cw / 2,
          body = puppet(a, h, smooth());
        const at = (left, top) => div().absolute().left(left).top(top);
        if (!smooth() || a.settled) return at(mid, feet(mid)).child(body);
        if (a.mood === "blocked")
          return at(mid, feet(mid))
            .child(body)
            .loop("top", {
              from: feet(mid),
              to: feet(mid) - 8,
              period: 460,
              easing: "ease-out",
            });
        if (a.mood !== "working" || a.kind !== "claude")
          return at(mid, feet(mid)).child(body);
        // A short pace, so a straight line between its ends stays on the curve.
        const reach = Math.max(1, Math.min(30, (slot - cw - 8) / 2)),
          from = mid - reach,
          to = mid + reach,
          period = reach * 116;
        return at(from, 0)
          .w(cw)
          .h(46)
          .loop("left", { from, to, period, easing: "linear" })
          .child(
            at(0, feet(from))
              .child(body)
              .loop("top", {
                from: feet(from),
                to: feet(to),
                period,
                easing: "linear",
              }),
          );
      }),
    );
}

export function pen(a, h, glide = smoothOpen()) {
  if (look() === "efficient")
    return div()
      .flex_none()
      .w(h * 1.6 + 6)
      .h(h + 6)
      .child(
        h_flex()
          .size_full()
          .pt(4)
          .items_center()
          .justify_center()
          .child(calmPuppet(a, (h * CALM) / 16.7)),
      );
  const slot = div()
      .relative()
      .flex_none()
      .w(h * 1.6 + 6)
      .h(h + 6),
    at = div()
      .absolute()
      .left(3)
      .top(6)
      .child(puppet(a, h, glide));
  if (!glide || a.settled) return slot.child(at);
  if (a.mood === "blocked")
    return slot.child(
      at.loop("top", { from: 6, to: 0, period: 460, easing: "ease-out" }),
    );
  if (a.mood === "working" && a.kind === "claude")
    return slot.child(
      at.loop("left", { from: 0, to: 6, period: 1280, easing: "linear" }),
    );
  return slot.child(at);
}

// An agent's title and how it's doing.
function words(t, a, now) {
  const loud = a.mood === "ready" || a.mood === "blocked";
  return [
    div()
      .flex_1()
      .min_w(0)
      .truncate()
      .text_size(12.5)
      .text_color(loud ? t.foreground : a.mood === "idle" ? t.dim : t.muted)
      .child(a.title),
    div()
      .flex_none()
      .text_size(12)
      .text_color(a.mood === "blocked" ? RED : loud ? t.foreground : t.dim)
      .child(
        a.mood === "ready"
          ? "Your turn"
          : a.mood === "done"
            ? `Done ${since(a, now)}`.trim()
            : since(a, now),
      ),
  ];
}

const agentLine = (t, a) =>
  h_flex()
    .id(`agent-${a.address}`)
    .gap(8)
    .items_center()
    .rounded(7)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .tooltip(a.title)
    .on_click((e, cx) => {
      cx.stop_propagation();
      if (!(e?.click_count > 1)) a.open();
    });

export const agentRow = (t, a, now) =>
  agentLine(t, a)
    .h(ROW)
    .pl(3)
    .pr(6)
    .child(pen(a, 16.7))
    .children(words(t, a, now));

// A straight piece of the cord, `h` long.
export const cord = (th, h) =>
  div()
    .absolute()
    .left(0)
    .top(0)
    .w(60)
    .h(h)
    .child(line(2.5, th.hue, (p) => p.move_to(X, 0).line_to(X, h)));

// The agents in the thread's root stand on its cord, so they read as the thread's own. `last`: nothing hangs below them.
export function crew(t, th, agents, now, last, ring) {
  const h = agents.length * CREW + 6,
    size = 16.7;
  return v_flex()
    .relative()
    .flex_none()
    .h(h)
    .pr(8)
    .child(cord(th, last ? h - 6 - CREW / 2 : h))
    .children(
      agents.map((a) =>
        ring(
          `agent-${a.address}`,
          agentLine(t, a)
            .relative()
            .h(CREW)
            .pl(44)
            .pr(6)
            .child(
              div()
                .absolute()
                .left(X - size * 0.8)
                .top((CREW - size) / 2 + 1)
                .child(
                  look() === "efficient"
                    ? calmPuppet(a, size)
                    : puppet(a, size, smoothOpen()),
                ),
            )
            .children(words(t, a, now)),
        ),
      ),
    );
}

export const diff = (d) =>
  h_flex()
    .gap(5)
    .flex_none()
    .text_size(11.5)
    .font_family("Geist Mono")
    .child(div().text_color(GREEN).child(`+${d.add}`))
    .child(div().text_color("#e07a7a").child(`−${d.del}`));

// The same counts for the line under a name: faded, so the name is read first.
export const quietDiff = (d) =>
  h_flex()
    .gap(5)
    .flex_none()
    .child(
      div()
        .text_color(GREEN + "99")
        .child(`+${d.add}`),
    )
    .child(div().text_color("#e07a7a99").child(`−${d.del}`));

const X = 21,
  NAME = 32,
  ROW = 30,
  CREW = 32,
  UNDER = 11;
// `short`: the goal fits one line.
export const headHeight = (goal, short) => (goal ? (short ? 47 : 64) : 34);
// The cord down the open thread's side, beside its title.
export const stem = (th, h) =>
  div()
    .absolute()
    .left(0)
    .top(0)
    .w(60)
    .h(h)
    .child(line(2.5, th.hue, (p) => p.move_to(X, 12).line_to(X, h)));
export const knot = (th) =>
  div()
    .absolute()
    .left(X - 7)
    .top(3)
    .size(14)
    .rounded_full()
    .bg(th.hue);

// One worktree: its branch off the cord, its name row, its agents. `row`: { id, name, shut, active, agents, notes, extra, click, menu, hint }
export function twig(t, th, row, last, now, ring = (_id, el) => el) {
  const under = row.under?.length ? UNDER : 0,
    h =
      NAME + under + row.agents.length * ROW + (row.notes?.length ?? 0) * NOTE,
    has = (mood) => row.agents.some((a) => a.mood === mood),
    busy = has("working");
  const side = () => div().absolute().left(0).top(0).w(60).h(h);
  const branch = side().child(
    line(
      row.shut ? 1.5 : 2.5,
      th.hue + (row.shut ? "66" : busy || has("blocked") ? "" : "88"),
      (p) => p.move_to(X, 0).cubic_bezier_to(46, 16, X, 13, 32, 16),
    ),
  );
  return (
    h_flex()
      .relative()
      .h(h)
      .flex_none()
      .pl(46)
      .pr(8)
      .items_start()
      .when(!last, (el) =>
        el.child(
          side().child(line(2.5, th.hue, (p) => p.move_to(X, 0).line_to(X, h))),
        ),
      )
      // The branch to a working agent breathes; a quiet one is dimmer and still.
      .child(
        busy && smoothOpen()
          ? branch.loop("opacity", { from: 0.4, to: 1, period: 4000 })
          : branch,
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .child(
            h_flex()
              .h(NAME + under)
              .items_center()
              .child(
                ring(
                  row.id,
                  v_flex()
                    .id(row.id)
                    .h(26 + under)
                    .flex_1()
                    .min_w(0)
                    .px(6)
                    .rounded(6)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .when(row.active, (el) => el.bg(th.hue + "26"))
                    .tooltip(row.hint)
                    .on_click((e, cx) => {
                      if (!(e?.click_count > 1)) row.click(e, cx);
                    })
                    .when(Boolean(row.menu), (el) =>
                      el.on_mouse_down("right", (_e, cx) => {
                        cx.stop_propagation();
                        row.menu();
                      }),
                    )
                    .child(
                      h_flex()
                        .h(26)
                        .w_full()
                        .gap(8)
                        .items_center()
                        .child(
                          div()
                            .flex_1()
                            .min_w(0)
                            .truncate()
                            .text_size(13)
                            .text_color(row.shut ? t.dim : t.foreground)
                            .child(row.name),
                        )
                        .children(row.extra),
                    )
                    .when(under > 0, (el) =>
                      el.child(
                        h_flex()
                          .h(12)
                          .mt(-4)
                          .w_full()
                          .gap(8)
                          .items_center()
                          .text_size(11)
                          .text_color(t.dim)
                          .children(row.under),
                      ),
                    ),
                ),
              ),
          )
          .children(
            row.agents.map((a) =>
              ring(`agent-${a.address}`, agentRow(t, a, now)),
            ),
          )
          .children(row.notes ?? []),
      )
  );
}
