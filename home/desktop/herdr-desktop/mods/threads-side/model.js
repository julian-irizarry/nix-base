// Pure matching of spaces to threads. No imports, so node can test it.

const trim = (path) =>
  path?.endsWith("/") ? path.replace(/(.)\/+$/, "$1") : (path ?? "");

export const threadKey = (machine, slug) =>
  JSON.stringify([machine ?? null, slug]);

// "" for the thread's root (or any folder in it), a worktree's key, or null when outside.
export function slotOf(thread, folder) {
  const root = trim(thread.root),
    at = trim(folder);
  if (!root || !at) return null;
  if (at === root) return "";
  if (!at.startsWith(`${root}/`)) return null;
  const first = at.slice(root.length + 1).split("/")[0];
  return thread.checkouts?.includes(first) ? first : "";
}

// One machine's threads with their spaces, oldest thread first; `others` belong to none.
export function group(threads, spaces) {
  const rank = (t) => `${t.created_at ?? "~"} ${t.slug}`; // unreadable ones last
  const sorted = [...threads].sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
  const groups = sorted.map((thread) => ({
    thread,
    slots: thread.root
      ? ["", ...(thread.checkouts ?? [])].map((key) => ({
          key,
          folder: key ? `${trim(thread.root)}/${key}` : trim(thread.root),
          spaces: [],
        }))
      : [],
  }));
  const others = [];
  for (const space of spaces) {
    let slot;
    for (const g of groups) {
      const key = slotOf(g.thread, space.folder);
      if (key === null) continue;
      slot = g.slots.find((s) => s.key === key);
      break;
    }
    if (slot) slot.spaces.push(space);
    else others.push(space);
  }
  // The space opened exactly there stands for the slot.
  for (const g of groups)
    for (const s of g.slots)
      s.spaces.sort(
        (a, b) =>
          Number(trim(b.folder) === s.folder) -
          Number(trim(a.folder) === s.folder),
      );
  return { groups, others };
}

// Where switching to a thread lands: the last used space, else root's, else null (open root).
export function resume(g, last) {
  const all = g.slots.flatMap((s) => s.spaces);
  return all.find((s) => s.id === last) ?? g.slots[0]?.spaces[0] ?? null;
}

// `ids` in the order the person gave them; ones it doesn't name keep theirs, at the bottom.
export function arrange(ids, order = []) {
  const known = order.filter((id) => ids.includes(id));
  return [...known, ...ids.filter((id) => !known.includes(id))];
}

// `id` dropped on `over` takes its place.
export function moved(ids, id, over) {
  if (id === over || !ids.includes(id) || !ids.includes(over)) return ids;
  const out = ids.filter((x) => x !== id);
  out.splice(ids.indexOf(over), 0, id);
  return out;
}

export const DOZE = 30 * 60000;
// Idle covers two things: it just answered ("ready", your turn), or it was left alone ("idle", asleep).
export function moodOf(status, since, now) {
  if (status === "error") return "blocked";
  if (status !== "idle") return status;
  return since && now - since < DOZE ? "ready" : "idle";
}

const URGENCY = { blocked: 5, ready: 3, done: 4, working: 2, idle: 1 };
// The `max` most urgent, still in their own order.
export function most(agents, max) {
  if (agents.length <= max) return agents;
  const keep = new Set(
    [...agents]
      .sort((a, b) => (URGENCY[b.mood] ?? 0) - (URGENCY[a.mood] ?? 0))
      .slice(0, max),
  );
  return agents.filter((a) => keep.has(a));
}

export function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// What `threads.js` DETAILS prints: the goal line, then "worktree<tab>git shortstat" lines.
export function parseDetails(text) {
  const [goal = "", ...lines] = text.split("\n");
  const stats = {};
  for (const line of lines) {
    const [tree, stat] = line.split("\t");
    if (stat === undefined) continue;
    stats[tree] = {
      add: Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0),
      del: Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0),
    };
  }
  return {
    goal: goal
      .replace(/^\*\*Goal\*\*:?/, "")
      .replace(/[`*]/g, "")
      .trim(),
    stats,
  };
}

// How well one word fits a text, and where: its start, a word's start, anywhere, or (when `loose`) its letters in order.
const NO = { score: 0, at: [] };
function fitAt(word, text, loose) {
  const at = text.indexOf(word),
    run = [...Array(word.length).keys()].map((i) => at + i);
  if (at === 0) return { score: 100, at: run };
  if (at > 0)
    return { score: /[^\p{L}\p{N}]/u.test(text[at - 1]) ? 80 : 55, at: run };
  if (!loose || word.length < 2) return NO;
  const spots = [];
  for (const letter of word) {
    const next = text.indexOf(letter, (spots.at(-1) ?? -1) + 1);
    if (next < 0) return NO;
    spots.push(next);
  }
  const score = 40 - (spots.at(-1) - spots[0] - spots.length + 1) * 3;
  return score > 0 ? { score, at: spots } : NO;
}
const fit = (word, text, loose) => fitAt(word, text, loose).score;

// Every word must fit somewhere: 0 when one doesn't. `entry`: { title, slug, trees, agents, goal, machine }
export function match(query, entry) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean),
    low = (x) => (x ?? "").toLowerCase();
  const fields = [
    [3, entry.title, true],
    [2.5, entry.slug, true],
    ...(entry.trees ?? []).map((x) => [2, x, true]),
    ...(entry.agents ?? []).map((x) => [1.5, x, false]),
    [1, entry.machine, false],
    [1, entry.goal, false],
  ];
  let total = 0;
  for (const word of words) {
    const best = Math.max(
      ...fields.map(
        ([weight, text, loose]) => weight * fit(word, low(text), loose),
      ),
    );
    if (!best) return 0;
    total += best;
  }
  return total;
}

// Threads by what they ask of you: [{ title, id, items }], empty ones left out.
export function columns(entries) {
  const has = (e, ...moods) => e.moods.some((m) => moods.includes(m)),
    out = { need: [], busy: [], quiet: [], archived: [] };
  for (const e of entries)
    out[
      e.archived
        ? "archived"
        : has(e, "blocked")
          ? "need"
          : has(e, "working")
            ? "busy"
            : "quiet"
    ].push(e);
  const rank = (e) => (has(e, "done") ? 2 : has(e, "ready") ? 1 : 0);
  out.quiet.sort((a, b) => rank(b) - rank(a) || b.touched - a.touched);
  out.archived.sort((a, b) => b.touched - a.touched);
  return [
    ["need", "Needs you"],
    ["busy", "Working"],
    ["quiet", "Quiet"],
    ["archived", "Archived"],
  ]
    .map(([id, title]) => ({ id, title, items: out[id] }))
    .filter((c) => c.items.length);
}

export const HOP = 60000;
// An agent that has waited on you this long stops hopping and stands still, in red.
export const settled = (mood, since, now) =>
  mood === "blocked" && (!since || now - since > HOP);

// A saved jump list, or an empty one when what was saved isn't one.
export const jumpList = (x) =>
  Array.isArray(x?.list) && Number.isInteger(x.at)
    ? { list: x.list, at: x.at }
    : { list: [], at: -1 };

// The jump list, like a browser's: { list: [space id], at }. Going somewhere new drops what was ahead.
const JUMPS = 100;
export function visit(jumps, id) {
  if (!id || jumps.list[jumps.at] === id) return jumps;
  const list = [...jumps.list.slice(0, jumps.at + 1), id].slice(-JUMPS);
  return { list, at: list.length - 1 };
}

// The nearest space `by` steps that way that can be shown, or null. Closed and offline ones are skipped, not forgotten.
export function jump(jumps, by, usable) {
  const now = jumps.list[jumps.at];
  for (let at = jumps.at + by; at >= 0 && at < jumps.list.length; at += by)
    if (jumps.list[at] !== now && usable(jumps.list[at]))
      return { list: jumps.list, at };
  return null;
}

// A folder name for another worktree of `repo`: api, api-2, api-3.
export function freeKey(repo, taken) {
  let key = repo;
  for (let n = 2; taken.includes(key); n++) key = `${repo}-${n}`;
  return key;
}

// A tab's saved layout as boxes from 0 to 1: rows and columns inside each other, sizes by weight.
export function cells(node, x = 0, y = 0, w = 1, h = 1) {
  if (!node.children) return [{ pane: node.id, x, y, w, h }];
  const sizes = node.children.map((c) => c.size?.weight ?? 1),
    total = sizes.reduce((a, b) => a + b, 0) || 1;
  let at = 0;
  return node.children.flatMap((c, i) => {
    const from = at / total,
      part = sizes[i] / total;
    at += sizes[i];
    return node.type === "column"
      ? cells(c, x, y + from * h, w, part * h)
      : cells(c, x + from * w, y, part * w, h);
  });
}

// The first `max`, giving up quiet ones from the end so the shown one and those that want you stay.
export function few(tabs, max) {
  const out = [...tabs];
  for (let i = out.length - 1; i >= 0 && out.length > max; i--)
    if (!out[i].active && !out[i].loud) out.splice(i, 1);
  return out;
}

// About how wide a row's name is, at its 13 px.
const nameWidth = (name) => Math.ceil([...name].length * 7.2);
const GAP = 8;

// How many tab marks (`each` px) fit beside a thread's longest name, which may take most of the row.
export function tabRoom(room, names, each) {
  const name = Math.min(Math.max(0, ...names.map(nameWidth)), room * 0.6);
  return Math.max(2, Math.floor((room - GAP - name - each) / each));
}

// Whether the counts (`texts`, at 11 px) fit after the whole name on its line.
export const inlineFits = (room, name, texts, edge) =>
  nameWidth(name) +
    GAP +
    Math.max(
      edge,
      texts.reduce((n, x) => n + [...x].length * 6.7 + GAP, 0),
    ) <=
  room;

// The least used of `n` colors: `keep` when nothing is used less, else the first.
export function spare(used, n, keep = 0) {
  const count = (i) => used.filter((x) => x === i).length;
  return Array.from({ length: n }, (_, i) => i).reduce(
    (best, i) => (count(i) < count(best) ? i : best),
    keep,
  );
}

const WEIGHT = { thread: 3, space: 2.5, agent: 2, tab: 1.5, archived: 1 };
// The tree narrowed to what fits. A word may fit a node or anything above it, but one must fit the node itself.
// node: { key, text, also: [more to search], kind, pick, kids }. Adds hit, score, marks (letters) and note (what `also` fitted).
export function sift(query, nodes) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean),
    top = words.map(() => 0),
    seen = new Map();
  const read = (node) => {
    const fits = words.map((word) => {
      const own = node.text ? fitAt(word, node.text.toLowerCase(), true) : NO;
      if (own.score >= 55) return own;
      const note = (node.also ?? []).find(
        (x) => x && fitAt(word, x.toLowerCase(), false).score,
      );
      return note ? { score: 45, at: [], note } : own;
    });
    fits.forEach((f, i) => {
      top[i] = Math.max(top[i], f.score);
    });
    seen.set(node, fits);
    (node.kids ?? []).forEach(read);
  };
  nodes.forEach(read);
  // Letters in order only count for a word that is nowhere as written, and then only the tightest.
  const walk = (node, above) => {
    const own = seen
      .get(node)
      .map((f, i) =>
        f.score > 40 || (top[i] <= 40 && f.score > top[i] - 12) ? f : NO,
      );
    const hit =
      Boolean(node.pick) &&
      (!words.length || own.some((f) => f.score)) &&
      own.every((f, i) => f.score || above[i]);
    const score = hit
      ? own.reduce((sum, f, i) => sum + Math.max(f.score, above[i] / 4), 0) *
        (WEIGHT[node.kind] ?? 1)
      : 0;
    const kids = (node.kids ?? [])
      .map((k) =>
        walk(
          k,
          own.map((f, i) => Math.max(f.score, above[i])),
        ),
      )
      .filter(Boolean);
    if (words.length && !hit && !kids.length) return null;
    return {
      ...node,
      kids,
      hit,
      score,
      marks: hit
        ? [...new Set(own.flatMap((f) => f.at))].sort((a, b) => a - b)
        : [],
      note: hit ? (own.find((f) => f.note)?.note ?? null) : null,
    };
  };
  return nodes
    .map((n) =>
      walk(
        n,
        words.map(() => 0),
      ),
    )
    .filter(Boolean);
}

// Blocks into `n` columns, each to the shortest so far: [[index, top], ...] per column.
export function pack(heights, n, gap = 0) {
  const cols = Array.from({ length: n }, () => ({ end: 0, items: [] }));
  heights.forEach((h, i) => {
    const to = cols.reduce((a, b) => (b.end < a.end ? b : a));
    to.items.push([i, to.end]);
    to.end += h + gap;
  });
  return cols.map((c) => c.items).filter((c) => c.length);
}

// Percent busy between two first lines of /proc/stat, or null without an earlier one.
export function load(before, now) {
  const read = (line) =>
      (line ?? "").trim().split(/\s+/).slice(1, 9).map(Number),
    a = read(before),
    b = read(now);
  if (a.length < 5 || b.length < 5) return null;
  const by = b.map((n, i) => n - a[i]),
    all = by.reduce((x, y) => x + y, 0);
  return all > 0 ? Math.round(100 * (1 - (by[3] + by[4]) / all)) : null; // idle, iowait
}

// The host in an ssh command line, without user, port or options.
export function sshHost(argv) {
  if (!/(^|\/)ssh$/.test(argv?.[0] ?? "")) return null; // still the shell that starts it
  const rest = argv.slice(1);
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("-")) {
      const url = rest[i].startsWith("ssh://"),
        host = rest[i].replace(/^ssh:\/\//, "").replace(/^.*@/, "");
      return (
        (url ? host.replace(/\/.*$/, "").replace(/:\d+$/, "") : host).replace(
          /^\[(.*)\]$/,
          "$1",
        ) || null
      ); // only a URL has a port
    }
    if (/^-[A-Za-z]*[BbcDEeFIiJLlmOoPpQRSWw]$/.test(rest[i])) i++; // its value is the next word
  }
  return null;
}

// Where each terminal's ssh went: asked again now and then, since the next ssh in it may go elsewhere.
export class Hosts {
  constructor() {
    this.of = {};
    this.asked = {};
  }

  // Terminals to ask about, of those running ssh now. The first asks may still see the shell that starts it.
  due(ssh, now) {
    for (const id of Object.keys(this.asked))
      if (!ssh.includes(id)) {
        delete this.asked[id];
        delete this.of[id];
      }
    return ssh.filter((id) => {
      const a = this.asked[id];
      return !a || now - a.at >= (this.of[id] || a.times > 5 ? 30000 : 2000);
    });
  }

  // True when it changed.
  got(id, argv, now) {
    this.asked[id] = { at: now, times: (this.asked[id]?.times ?? 0) + 1 };
    const host = sshHost(argv) ?? this.of[id] ?? null,
      changed = host !== (this.of[id] ?? null);
    this.of[id] = host;
    return changed;
  }
}
