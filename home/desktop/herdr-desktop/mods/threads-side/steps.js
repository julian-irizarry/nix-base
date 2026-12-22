// Agents that step between fixed poses, drawn as half-block text. Herdr redraws for `.frames` only when
// the pose changes, but about 30 times a second for `.loop`. One beat for all of them, so they share redraws.
import { div } from "gpui-kit";

const BEAT = 320,
  COLS = 16;
const rect = (x, y, w, h) => ({ x, y, w, h });
const has = (list, x, y) =>
  list.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);

// A pose moved by dx, dy on a canvas of cols x rows pixels, two rows to a line of text.
export function toText({ fill, holes }, dx, dy, cols, rows) {
  const on = (x, y) => has(fill, x - dx, y - dy) && !has(holes, x - dx, y - dy);
  const lines = [];
  for (let y = 0; y < rows; y += 2) {
    let line = "";
    for (let x = 0; x < cols; x++)
      line += on(x, y) ? (on(x, y + 1) ? "█" : "▀") : on(x, y + 1) ? "▄" : " ";
    lines.push(line);
  }
  return lines.join("\n");
}

function crab(left, right, long) {
  const leg = (x, i) => rect(x, 8, 1, long === null || i % 2 === long ? 2 : 1);
  return {
    fill: [
      rect(2, 0, 12, 8),
      rect(0, left, 2, 2),
      rect(14, right, 2, 2),
      ...[3, 5, 10, 12].map(leg),
    ],
    holes: [rect(4, 2, 1, 2), rect(11, 2, 1, 2)],
  };
}
const robot = (look, antenna) => ({
  fill: [
    rect(2, 2, 12, 7),
    rect(1, 4, 14, 2),
    rect(4, 9, 2, 1),
    rect(10, 9, 2, 1),
    ...(antenna ? [rect(7, 0, 2, 2)] : []),
  ],
  holes: [rect(4 + look, 4, 2, 2), rect(10 + look, 4, 2, 2)],
});

const PACE = [0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1],
  HOP = 4;
// [pose, dx, dy] for each beat, or null when the agent holds still.
export function moves(kind, mood) {
  if (kind === "claude") {
    if (mood === "working")
      return PACE.map((dx, i) => [
        i % 2 ? crab(1, 5, 0) : crab(5, 1, 1),
        dx,
        HOP,
      ]);
    if (mood === "blocked")
      return [
        [crab(1, 1, null), 3, HOP],
        [crab(0, 0, null), 3, 1],
      ];
    if (mood === "done")
      return [
        [crab(1, 1, null), 3, HOP],
        [crab(4, 4, null), 3, HOP],
      ];
    return null;
  }
  if (mood === "working")
    return [0, 0, 0, -1, -1, -1, 0, 0, 0, 1, 1, 1].map((look, i) => [
      robot(look, i % 4 < 2),
      3,
      HOP,
    ]);
  if (mood === "blocked")
    return [
      [robot(0, true), 3, HOP],
      [robot(0, false), 3, 1],
    ];
  return null;
}

// A small part that steps by itself on a still body: `frames` are lines of blocks, each block 1 wide and 2 tall.
export const tick = (frames, x, y, u, color) =>
  div()
    .absolute()
    .left(x * u)
    .top(y * u)
    .w(6 * u)
    .h(7 * u)
    .font_family("Geist Mono")
    .text_size(1.7 * u)
    .line_height(`${2 * u}px`)
    .whitespace_nowrap()
    .text_color(color)
    .child(frames[0])
    .frames(frames, BEAT);

// Fills the same 16 x 10 box as the smooth puppet; pacing and hops spill 3 to each side and 4 above.
const drawn = new Map(); // the text never changes, and drawing it again for every agent is slow
export function stepper(name, list, u, color) {
  const draw = (second) =>
    list.map(([pose, dx, dy]) =>
      toText(
        second
          ? {
              ...pose,
              holes: pose.holes.map((r) => ({ ...r, x: r.x - 1, w: r.w + 1 })),
            }
          : pose,
        dx,
        dy,
        COLS + 6,
        10 + HOP,
      ),
    );
  if (!drawn.has(name)) drawn.set(name, [draw(false), draw(true)]);
  const [once, again] = drawn.get(name);
  // Twice, a third of a pixel apart: the font leaves a hairline between blocks.
  const layer = (frames, x) =>
    div()
      .absolute()
      .left(x - 3 * u)
      .top(-HOP * u)
      .w(40 * u)
      .h(14 * u)
      .font_family("Geist Mono")
      .text_size(1.7 * u)
      .line_height(`${2 * u}px`)
      .whitespace_nowrap()
      .text_color(color)
      .child(frames[0])
      .frames(frames, BEAT);
  return [layer(once, 0), layer(again, 0.35 * u)];
}
