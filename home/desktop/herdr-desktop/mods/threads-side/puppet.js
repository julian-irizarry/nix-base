// Agents as jointed pixel puppets on a 16x10 grid. Every joint is a native loop, so nothing re-renders.
// The moves follow nix-base/home/cli/herdr/sprites.py: scuttle, look around, cheer, panic, doze.
import { div } from "gpui-kit";
import { moves, stepper, tick } from "./steps.js";

export const RED = "#ff4d4d",
  GREEN = "#6fce8f";
const DARK = "#14161c";
const OWN = { claude: "#d97757", robot: "#c9d1e6" };
const DULL = { claude: "#8c523f", robot: "#828894" }; // asleep on a cord: see-through would show it

// Calm agents stay in place: a working crab lifts one arm, then the other, and a robot looks around.
const UP = "██\n\n",
  DOWN = "\n\n██",
  LEFT = [UP, UP, DOWN, DOWN],
  RIGHT = [DOWN, DOWN, UP, UP];
const LOOK = [
  " ██",
  " ██",
  " ██",
  "██",
  "██",
  "██",
  " ██",
  " ██",
  " ██",
  "  ██",
  "  ██",
  "  ██",
];
const odd = (a) =>
  [...(a.address ?? "")].reduce((n, x) => n + x.charCodeAt(0), 0) % 2 === 1;

function crab(a, u, c, step) {
  const s = a.mood,
    calm = a.calm && s === "working",
    busy = s === "working" && !calm,
    cheer = s === "done",
    panic = s === "blocked";
  const part = (x, y, w, h, color = c) =>
    div()
      .absolute()
      .left(x * u)
      .top(y * u)
      .w(w * u)
      .h(h * u)
      .bg(color);
  const claw = (x, first) => {
    if (calm) return tick(first === odd(a) ? LEFT : RIGHT, x, 1, u, c);
    const el = part(x, panic ? 0.5 : cheer ? 1 : 5, 2.2, 2);
    if (busy)
      return el.loop("top", {
        from: (first ? 1 : 5) * u,
        to: (first ? 5 : 1) * u,
        period: step * 4,
      });
    if (cheer && !a.calm)
      return el.loop("top", { from: 0.5 * u, to: 3.5 * u, period: 900 });
    return el;
  };
  const leg = (x, first) => {
    const el = part(x, 7.8, 1, panic ? 2.2 : 2);
    return busy
      ? el.loop("height", {
          from: (first ? 2.2 : 0.8) * u,
          to: (first ? 0.8 : 2.2) * u,
          period: step * 2,
        })
      : el;
  };
  const eye = (x) =>
    s === "idle" ? part(x - 0.5, 3.2, 2, 0.8, DARK) : part(x, 2, 1.1, 2, DARK);
  return [
    claw(0, true),
    claw(13.8, false),
    leg(3, true),
    leg(5, false),
    leg(10, true),
    leg(12, false),
    part(2, 0, 12, 8),
    eye(4),
    eye(11),
  ];
}

function robot(a, u, c, step) {
  const s = a.mood,
    calm = a.calm && s === "working",
    busy = s === "working" && !calm;
  const part = (x, y, w, h, color = c) =>
    div()
      .absolute()
      .left(x * u)
      .top(y * u)
      .w(w * u)
      .h(h * u)
      .bg(color);
  const antenna = part(7, 0, 2, 2.2);
  const eye = (x) => {
    if (s === "idle") return part(x, 5.2, 2, 0.8, DARK);
    if (calm) return tick(LOOK, x - 1, 4, u, DARK);
    const el = part(x, 4, 2, 2, DARK);
    return busy
      ? el.loop("left", {
          from: (x - 1.3) * u,
          to: (x + 1.3) * u,
          period: step * 16,
        })
      : el;
  };
  return [
    busy
      ? antenna.loop("opacity", { from: 0.2, to: 1, period: step * 6 })
      : s === "blocked" && !a.settled
        ? antenna.loop("opacity", { from: 0, to: 1, period: 300 })
        : antenna,
    part(1, 4, 14, 2),
    part(4, 8.8, 2, 1.2),
    part(10, 8.8, 2, 1.2),
    part(2, 2, 12, 7),
    eye(4),
    eye(10),
    ...(s === "done" ? [part(6, 7, 4, 0.9, DARK)] : []),
  ];
}

// The hop is a smooth loop, the only one here: it ends after a minute (`settled`), so its cost does too.
export function calmPuppet(a, h) {
  const body = puppet({ ...a, calm: true, settled: true }, h, false);
  if (a.mood !== "blocked" || a.settled) return body;
  return div()
    .relative()
    .flex_none()
    .w(h * 1.6)
    .h(h)
    .child(
      div()
        .absolute()
        .left(0)
        .top(0)
        .child(body)
        .loop("top", {
          from: 0,
          to: -h * 0.4,
          period: 460,
          easing: "ease-out",
        }),
    );
}

// Never moves: its color alone says how it's doing.
export const stillPuppet = (a, h) =>
  puppet(
    {
      ...a,
      mood: a.mood === "working" ? "ready" : a.mood,
      calm: true,
      settled: true,
    },
    h,
    false,
  );

// A gold crown on the one that coordinates the thread. It stands out above the puppet's own box.
function crowned(a, h, smooth) {
  const u = h / 10,
    head = a.kind === "robot" ? 1.6 : -0.2;
  const gold = (x, y, w, tall) =>
    div()
      .absolute()
      .left(x * u)
      .top((head + y) * u)
      .w(w * u)
      .h(tall * u)
      .bg("#ffd34d");
  return div()
    .relative()
    .flex_none()
    .w(16 * u)
    .h(h)
    .child(puppet({ ...a, lead: false }, h, smooth))
    .children([
      gold(4, -1.5, 8, 1.7),
      ...[4, 7.2, 10.4].map((x) => gold(x, -3.2, 1.6, 1.8)),
    ]);
}

// `h` tall and 1.6 times as wide. Its color is its own until it finishes or needs you.
export function puppet(a, h, smooth) {
  if (a.lead) return crowned(a, h, smooth);
  const u = h / 10,
    c =
      a.mood === "blocked"
        ? RED
        : a.mood === "done"
          ? GREEN
          : (a.calm && a.mood === "idle" ? DULL : OWN)[a.kind],
    step = 160;
  const steps = smooth || a.settled ? null : moves(a.kind, a.mood);
  if (steps)
    return div()
      .relative()
      .flex_none()
      .w(16 * u)
      .h(h)
      .children(stepper(`${a.kind}-${a.mood}`, steps, u, c));
  const body = div()
    .absolute()
    .left(0)
    .top(0)
    .w(16 * u)
    .h(h)
    .children((a.kind === "robot" ? robot : crab)(a, u, c, step));
  return (
    div()
      .relative()
      .flex_none()
      .w(16 * u)
      .h(h)
      // Awake or asleep, a waiting agent holds still: any loop redraws the window for as long as it shows.
      .child(a.mood === "idle" && !a.calm ? body.opacity(0.6) : body)
  );
}
