// Workspace spaces adapted from Herdr's shipped spaces mod. Worktrees sit under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Their agents show as rings. Click to
// switch, right-click for its menu, drag to reorder.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  spaces,
  machines,
  panes,
  run,
  openOverlay,
  exec,
  hc,
  shared,
  setShared,
  watchFolder,
  window,
  checking,
  agents,
  setAgentOrder,
  layoutOptions,
} from "herdr";
import { ThreadStore, focused, newThread } from "./threads.js";
import { arrange, threadKey } from "./model.js";
import { liveAgents } from "./live.js";
import { Nav } from "./nav.js";
import { Splits, marks } from "./tabs.js";
import { small, smooth } from "./strands.js";
import { puppet, RED } from "./puppet.js";

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp)
    for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map((s) => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}
const RAIL_CELL = 32;
// Threads start this far in, under their machine's name.
const NEST = 17;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare"
    ? base(common.slice(0, -own.length - 1))
    : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

export const PALETTE = [
  ["ansi6", "Cyan"],
  ["ansi3", "Yellow"],
  ["ansi4", "Blue"],
  ["ansi5", "Magenta"],
  ["ansi2", "Green"],
  ["ansi1", "Red"],
];
export const DEFAULT_COLOR = PALETTE[0][0];
// A colored square with the space's first letter, or its leading emoji. Theme colors can be
// too pale under a letter, so color names map to one strong color per hue, light and dark alike.
const STRONG = {
  ansi6: "#1b8a7e",
  ansi3: "#c8653a",
  ansi4: "#3f74d9",
  ansi5: "#7461e0",
  ansi2: "#2f8f55",
  ansi1: "#c24f84",
};
const lettersOn = () => layoutOptions().space_marks === "letter";
// The color a space shows: the swatches in its menu use the same one.
export const markFill = (t, color) =>
  (lettersOn() && STRONG[color ?? DEFAULT_COLOR]) || colorFill(t, color);
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const letterMark = (name, fill, size, text) =>
  h_flex()
    .size(size)
    .flex_none()
    .rounded(5)
    .bg(fill)
    .items_center()
    .justify_center()
    .text_size(text)
    .font_bold()
    // White on the strong colors; on a custom color, whichever of white or near-black reads better.
    .text_color(
      /^#[0-9a-f]{6}$/i.test(fill) &&
        !Object.values(STRONG).includes(fill) &&
        luminance(fill) > 0.18
        ? "#1b1b1b"
        : "#ffffff",
    )
    .child(EMOJI.exec(name)?.[0] ?? [...name][0]?.toUpperCase() ?? "?");

const colorFill = (t, color) =>
  typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
    ? color
    : (t[color ?? DEFAULT_COLOR] ?? t[DEFAULT_COLOR]);

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI =
  /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

// A space speaks up only when something in it needs you.
function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

function tone(t, status) {
  return t[status] ?? t.unknown;
}

export async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0
    ? (JSON.parse(result.stdout).machines ?? []).filter((m) => !m.temporary)
    : null;
}

export class SpaceList {
  constructor(cx, persist) {
    this.persist = persist;
    this.threads = new ThreadStore(persist);
    this.nav = new Nav(cx, this.threads);
    this.splits = new Splits();
    this.git = {}; // location key -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // location key -> when it was last looked at
    this.unsure = new Set(); // locations git couldn't answer for (a machine away)
    this.pending = new Set(); // locations to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its location key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false;
    try {
      this.reconnecting = JSON.parse(
        localStorage.getItem("machines.reconnecting") ?? "{}",
      );
      if (
        !this.reconnecting ||
        typeof this.reconnecting !== "object" ||
        Array.isArray(this.reconnecting)
      )
        this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch {
      this.reconnecting = {};
    }
    try {
      this.folded = new Set(
        JSON.parse(localStorage.getItem("machines.folded") ?? "[]"),
      );
    } catch {
      this.folded = new Set();
    }
    if (checking()) return;
    this.refreshMachines(cx);
    cx.timer.every(15000, (cx) => {
      if (window()?.visible) this.refreshMachines(cx);
    });
    cx.timer.every(30000, (cx) => {
      if (window()?.visible && agents().length) cx.notify();
    }); // ages, and who dozed off
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => {
      if (window()?.visible) this.checkNew(cx);
    });
  }

  save(key, value) {
    if (this.persist) localStorage.setItem(key, JSON.stringify(value));
  }

  refreshThreads(cx, sure) {
    if (this.machinesLoaded)
      this.threads.forget(this.machines.map((m) => m.name));
    this.threads.refresh(
      [
        null,
        ...this.machines
          .filter((m) => m.state === "connected")
          .map((m) => m.name),
      ],
      cx,
      sure,
    );
    this.threads.refreshDetails(cx, sure);
  }

  checkNew(cx) {
    if (this.nav.stale) cx.notify();
    const now = Date.now();
    const front = Boolean(window()?.active);
    const changed = shared("threads.changed");
    if ((front && !this.front) || changed !== this.changedAt)
      this.refreshThreads(cx, true);
    this.changedAt = changed;
    this.front = front;
    const sp = spaces(),
      ms = machines(),
      ps = panes();
    this.splits.check(
      [
        null,
        ...ms.filter((m) => m.name && m.layout === "ready").map((m) => m.name),
      ],
      sp,
      ps,
      front,
      cx,
    );
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, ps, ms);
    if (due.size) this.refreshGit(due, cx);
    if (this.finished) {
      this.finished = false;
      this.threads.refreshDetails(cx, true);
    }
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, ms) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations)
      if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const keys = new Set(placeByKey.keys());
    for (const k of Object.keys(this.git))
      if (!keys.has(k)) {
        delete this.git[k];
        delete this.checked[k];
        this.unsure.delete(k);
      }
    const repos = new Set(
      Object.values(this.git)
        .filter(Boolean)
        .map((g) => g.repo),
    );
    for (const [repo, pending] of this.watching)
      if (!repos.has(JSON.stringify([null, repo]))) {
        this.watching.delete(repo);
        pending.cancel();
      }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at))
      if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] =
        p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.finished = true;
      if (this.busy[p.pane] && !busy[p.pane])
        this.sameRepo(at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (
        active &&
        (this.git[key] || this.unsure.has(key)) &&
        !this.folded.has(machine) &&
        now - (this.checked[key] ?? 0) > FALLBACK
      )
        due.add(key);
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [
      key,
      ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : []),
    ];
  }

  refreshMachines(cx) {
    cx.spawn(async (cx) => {
      const state = () =>
          JSON.stringify([
            this.machines,
            this.machinesLoaded,
            this.reconnecting,
          ]),
        before = state();
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (
              machine.state !== "connected" ||
              !Object.hasOwn(this.reconnecting, machine.name)
            )
              continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      this.refreshThreads(cx);
      if (state() !== before) cx.notify();
    });
  }

  rebuilt(machine) {
    return (
      machine?.state === "unreachable" &&
      /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "")
    );
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = (this.reconnecting[name] ??= { machine, removed: false });
    state.busy = true;
    state.error = null;
    this.save("machines.reconnecting", this.reconnecting);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ask = async (args) => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try {
              error = JSON.parse(r.stdout || r.stderr).error?.message;
            } catch {}
            throw new Error(
              error || r.stderr || r.stdout || "Couldn't connect.",
            );
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.save("machines.reconnecting", this.reconnecting);
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        this.save("machines.folded", [...this.folded]);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.save("machines.reconnecting", this.reconnecting);
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(
          Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
            while (next < keys.length) await this.check(keys[next++], cx);
          }),
        );
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec(
          "git",
          ["rev-parse", "--path-format=absolute", "--show-toplevel"],
          { cwd, on },
        ),
        exec(
          "git",
          ["rev-parse", "--path-format=absolute", "--git-common-dir"],
          { cwd, on },
        ),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (
          !/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)
        ) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""),
        repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec(
          "git",
          ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
          { cwd, on },
        ),
      );
      const name = repoName(repo);
      const [ahead, behind] =
        counts.code === 0
          ? counts.stdout.trim().split(/\s+/).map(Number)
          : [0, 0];
      const info = {
        name,
        branch:
          branch.code === 0
            ? branch.stdout.trim().replace(/^refs\/heads\//, "")
            : "(detached)",
        ahead,
        behind,
        repo: JSON.stringify([on, repo]),
        linked: repo !== `${top}/.git`,
      };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter(
            (k) => this.git[k]?.repo === mine,
          );
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w, thread = false) {
    // Without the machine's list, a folder that looks like a thread's keeps its worktree from being removed.
    const maybe =
      !this.threads.lists[w.machine ?? ""] &&
      /\/threads\/[^/]+(\/|$)/.test(place(w, panes()) ?? "");
    openOverlay({
      mod: "threads-side",
      kind: "popup",
      width: 216,
      height: 260,
      props: { menu: "space", space: w.id, thread: thread || maybe },
    });
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(sp, ps) {
    const { locations } = spaceLocations(sp, ps);
    const now = Date.now();
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      if (
        !this.shown.has(w.id) &&
        (key in this.git || now - (this.born[w.id] ??= now) > 1500)
      )
        this.shown.add(w.id);
      return { w, i, g: this.git[key] ?? null };
    });
    const mains = new Set(
      list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo),
    );
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const worktrees = new Map();
    for (const r of list) {
      if (!nested(r)) continue;
      if (!worktrees.has(r.g.repo)) worktrees.set(r.g.repo, []);
      worktrees.get(r.g.repo).push({ ...r, tree: true });
    }
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: false });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      for (const k of worktrees.get(r.g.repo) ?? []) out.push(k);
    }
    return out.filter((r) => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ms, colors, width) {
    const now = Date.now(),
      live = liveAgents(now),
      ps = panes();
    this.splits.panes = Map.groupBy(ps, (p) => p.tab);
    const all = new Set([
      null,
      ...sp.map((s) => s.machine ?? null),
      ...this.machines.map((m) => m.name),
    ]);
    const threads = new Map(
      [...all].map((m) => [
        m,
        this.threads.group(
          m,
          sp.filter((s) => (s.machine ?? null) === m),
        ),
      ]),
    );
    const others = new Set([...threads.values()].flatMap((g) => g.others));
    for (const s of sp) if (!others.has(s)) this.shown.add(s.id);
    for (const [m, g] of threads) this.threads.track(m, g.groups);
    this.threads.trackOther(sp.find((s) => s.active && others.has(s)));
    this.threads.unfocus(
      threads,
      (m) =>
        Boolean(m) &&
        this.machinesLoaded &&
        !this.machines.some((k) => k.name === m) &&
        !this.reconnecting[m],
    );
    const { locations } = spaceLocations(sp, ps);
    const keyOf = new Map(sp.map((s, i) => [s, locations[i].key]));
    const gitOf = (s) => this.git[keyOf.get(s)] ?? null;
    const rows = this.ordered(
      sp.filter((s) => others.has(s)),
      ps,
    );
    const fromIndex =
      this.pressed === null ? -1 : sp.findIndex((s) => s.id === this.pressed);
    const draw = (r) => {
      const fill = markFill(t, colors[r.w.id]),
        id = `space-${r.w.id}`;
      nav.group = id;
      if (!collapsed)
        nav.add({
          id,
          parent: `others-${r.w.machine ?? ""}`,
          active: r.w.active,
          go: () => run("space.select", { id: r.w.id }),
        });
      return collapsed
        ? this.compact(r, t, fill)
        : nav.ring(
            t,
            id,
            this.row(
              r,
              t,
              fill,
              fromIndex,
              sp,
              live,
              threads.get(r.w.machine ?? null)?.groups.length > 0,
            ),
          );
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    const nav = this.nav,
      childAt = (this.childAt = new Map()); // a row's group -> its place among the list's children
    nav.items = [];
    nav.drawn = nav.on;
    let focusNav = null;
    this.focusView = null; // what fills the list instead, when one thread has the focus
    let before = 0;
    const remote = arrange(
      [
        ...new Set([
          ...rows.map((r) => r.w.machine).filter(Boolean),
          ...this.machines.map((m) => m.name),
          ...Object.keys(this.reconnecting),
        ]),
      ].sort(),
      shared("threads.machines") ?? [],
    );
    const loading = (m) => {
      const layout = ms.find((k) => k.name === m)?.layout;
      return (
        layout === "loading" ||
        (!layout &&
          this.machines.some((k) => k.name === m && k.state === "connected")) ||
        sp.some((s) => (s.machine ?? null) === m && !this.shown.has(s.id))
      );
    };
    const loadingRow = (m) =>
      h_flex()
        .id(`machine-loading-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .items_center()
        .when(collapsed, (el) => el.justify_center())
        .text_size(12)
        .text_color(t.dim)
        .child(collapsed ? "…" : "Loading…");
    if (collapsed && !remote.length && !threads.get(null).groups.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex((r) => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    // The only computer needs no heading, except to warn that its threads may be out of date.
    const solo =
      !collapsed &&
      !remote.length &&
      !(this.threads.errors[""] && this.threads.lists[""]);
    if (solo) this.folded.delete(null);
    const inOrder = machineNames.flatMap((m) => [
      ...(threads.get(m)?.groups ?? []).flatMap((g) =>
        g.slots.flatMap((s) => s.spaces),
      ),
      ...rows.filter((r) => (r.w.machine ?? null) === m).map((r) => r.w),
    ]);
    setAgentOrder(
      inOrder.flatMap((s) => live.get(s.id) ?? []).map((a) => a.address),
    );
    const rows_ = machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine =
        this.machines.find((k) => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login =
        machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const own = threads.get(m)?.groups ?? [];
      const here = sp
        .filter((s) => (s.machine ?? null) === m)
        .flatMap((s) => live.get(s.id) ?? []);
      const need = here.filter((a) => a.mood === "blocked"),
        busy = here.filter((a) => a.mood === "working").length;
      const fold = (cx) => {
        folded ? this.folded.delete(m) : this.folded.add(m);
        this.save("machines.folded", [...this.folded]);
        cx.notify();
      };
      const hid = `machine-${m ?? "local"}`,
        start = nav.items.length;
      nav.group = hid;
      if (!collapsed && !solo)
        nav.add({
          id: hid,
          isOpen: !folded,
          open: fold,
          close: fold,
          go: fold,
          stays: true,
        });
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`)
        .size(13)
        .flex_none();
      const badge = div()
        .absolute()
        .right(-3)
        .bottom(-2)
        .size(6)
        .rounded(3)
        .border_1()
        .border_color(t.chrome)
        .bg(connected ? t.ansi2 : t.dim);
      const box = h_flex()
        .id(`machine-${m ?? "local"}`)
        .flex_none()
        .items_center()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .when(collapsed, (el) =>
          el
            .h(26)
            .mt(4)
            .w(RAIL_CELL)
            .justify_center()
            .rounded(6)
            .text_color(need.length ? RED : t.dim)
            .tooltip(
              login
                ? `${m} needs a login: run ${login}. Click for Copy.`
                : m
                  ? `${m} · ${connected ? "connected" : "offline"}`
                  : "This computer",
            )
            .on_click((_e, cx) => {
              if (login) run("app.settings", { section: "machines" });
              else fold(cx);
            }),
        )
        // The machine is the strongest line; its threads line up under its name.
        .when(!collapsed, (el) =>
          el
            .h(34)
            .px(8)
            .gap(9)
            .rounded(8)
            .mt(m ? 22 : 0)
            .text_size(12)
            .text_color(t.dim)
            .on_hover((on, cx) => {
              this.hovered = on
                ? m
                : this.hovered === m
                  ? undefined
                  : this.hovered;
              cx.notify();
            }),
        );
      // This computer stays first; the others can be dragged.
      if (!collapsed && !m) box.on_click((_e, cx) => fold(cx));
      if (!collapsed && m)
        box.on_mouse_down("right", () =>
          openOverlay({
            mod: "threads-side",
            kind: "popup",
            width: 200,
            height: 80,
            props: {
              menu: "move",
              kind: "machine",
              machine: null,
              id: m,
              ids: remote,
            },
          }),
        );
      const head = (
        collapsed || !m
          ? box
          : this.threads.drags(t, box, box, {
              kind: "machine",
              machine: null,
              id: m,
              ids: remote,
              click: fold,
            })
      )
        .when(machine?.keeps_running_after_logout === false, (el) =>
          el.child(
            div()
              .id(`machine-logout-${m}`)
              .flex_none()
              .text_color(t.blocked)
              .tooltip("Agents stop when you disconnect. Click for the fix.")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                openOverlay({ mod: "machine-add", kind: "dialog", width: 560 });
              })
              .child("⚠"),
          ),
        )
        .when(!collapsed, (el) =>
          el.child(
            div()
              .flex_none()
              .text_color(connected ? t.foreground : t.dim)
              .child(
                svg(
                  `mods/workspace-chrome/${m ? "server" : "monitor"}.svg`,
                ).size(16),
              ),
          ),
        )
        .when(collapsed, (el) =>
          el.child(
            div()
              .relative()
              .flex_none()
              .child(icon)
              .when(Boolean(m), (el) => el.child(badge)),
          ),
        )
        .when(!collapsed, (el) =>
          el
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(15)
                .font_semibold()
                .text_color(connected ? t.foreground : t.dim)
                .child(m ?? "This computer"),
            )
            .when(
              connected &&
                Boolean(
                  this.threads.errors[m ?? ""] && this.threads.lists[m ?? ""],
                ),
              (el) =>
                el.child(
                  div()
                    .id(`machine-stale-${m ?? "local"}`)
                    .flex_none()
                    .text_color(t.blocked)
                    .tooltip(
                      `These threads may be out of date: ${this.threads.errors[m ?? ""]}`,
                    )
                    .child("⚠"),
                ),
            )
            .when(!connected && !rebuilt && !login, (el) =>
              el.child(
                div()
                  .flex_none()
                  .tooltip(
                    machine?.why ||
                      (machine?.state ?? "asleep").replace(/_/g, " "),
                  )
                  .child("Offline"),
              ),
            )
            .when(folded && need.length > 0, (el) =>
              el.child(puppet(need[0], 13, smooth())).child(
                div()
                  .flex_none()
                  .text_color(RED)
                  .child(
                    `${need.length} ${need.length === 1 ? "needs" : "need"} you`,
                  ),
              ),
            )
            .when(folded && connected && !need.length, (el) =>
              el.child(
                div()
                  .flex_none()
                  .child(
                    busy
                      ? `${busy} working`
                      : `${own.length} ${own.length === 1 ? "thread" : "threads"}`,
                  ),
              ),
            )
            .when(rebuilt, (el) =>
              el.child(
                h_flex()
                  .flex_none()
                  .gap(3)
                  .items_center()
                  .child(
                    div()
                      .max_w(140)
                      .truncate()
                      .child(repair?.error || "rebuilt ·"),
                  )
                  .child(
                    div()
                      .id(`machine-connect-${m}`)
                      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                      .text_color(repair?.error ? t.blocked : t.muted)
                      .hover((s) => s.text_color(t.foreground))
                      .tooltip(
                        repair?.error ||
                          "This machine was rebuilt or replaced. Click to connect to the new one.",
                      )
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        this.reconnect(machine, cx);
                      })
                      .child(repair?.busy ? "Connecting…" : "Connect"),
                  ),
              ),
            )
            .when(connected && !folded && this.hovered === m, (el) =>
              el.child(
                div()
                  .id(`machine-add-${m ?? "local"}`)
                  .tooltip(`New thread on ${m ?? "this computer"}`)
                  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                  .flex_none()
                  .px(4)
                  .rounded(4)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    newThread(m);
                  })
                  .child("+"),
              ),
            )
            .child(
              svg(
                `mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`,
              )
                .size(11)
                .flex_none(),
            ),
        );
      const empty = h_flex()
        .id(`machine-new-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .gap(7)
        .items_center()
        .rounded(7)
        .text_size(12)
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => newThread(m))
        .when(collapsed, (el) =>
          el
            .w(RAIL_CELL)
            .rounded(6)
            .justify_center()
            .tooltip(`New thread on ${m ?? "this computer"}`)
            .child(
              h_flex()
                .size(18)
                .rounded(5)
                .border_1()
                .border_color(t.dim)
                .items_center()
                .justify_center()
                .child(svg("mods/workspace-chrome/plus.svg").size(10)),
            ),
        )
        .when(!collapsed, (el) =>
          el
            .child(svg("mods/workspace-chrome/plus.svg").size(12))
            .child(m ? "New thread there" : "New thread"),
        );
      if (!collapsed && rebuilt) {
        before += 1;
        return [head];
      }
      const cell = collapsed ? railCell : (el) => el;
      const guidance =
        !collapsed && login
          ? [
              v_flex()
                .px(8)
                .pb(6)
                .gap(3)
                .flex_none()
                .child(
                  div()
                    .text_size(11)
                    .text_color(t.blocked)
                    .child("needs a login: run"),
                )
                .child(
                  h_flex()
                    .gap(5)
                    .items_center()
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .truncate()
                        .tooltip(login)
                        .text_size(11)
                        .text_color(t.muted)
                        .child(login),
                    )
                    .child(
                      div()
                        .id(`machine-login-copy-${m}`)
                        .flex_none()
                        .px(5)
                        .py(2)
                        .rounded(4)
                        .text_size(11)
                        .text_color(t.foreground)
                        .bg(t.raised)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover))
                        .on_click((_e, cx) => {
                          cx.stop_propagation();
                          cx.write_to_clipboard(login);
                          this.copiedLogin = login;
                          cx.notify();
                        })
                        .child(this.copiedLogin === login ? "Copied" : "Copy"),
                    ),
                ),
            ]
          : [];
      const only = collapsed
        ? null
        : own.find((g) => threadKey(m, g.thread.slug) === focused());
      const nest = (el) =>
        div()
          .flex_none()
          .w_full()
          .pl(only || solo ? 0 : NEST)
          .child(el);
      const ids = own.map((g) => g.thread.slug);
      const common = {
        connected,
        git: gitOf,
        menu: (w) => this.menu(w, true),
        live,
        now,
        ids,
        splits: this.splits,
        nav,
      };
      if (only) {
        nav.items = [];
        const rest = [...threads.values()]
          .flatMap((g) => g.groups)
          .filter((g) => g !== only);
        const need = rest.filter((g) =>
          g.slots.some((s) =>
            s.spaces.some((x) =>
              live.get(x.id)?.some((a) => a.mood === "blocked"),
            ),
          ),
        ).length;
        this.focusView = [
          this.threads.row(t, m, only, {
            ...common,
            width: width - 16,
            fill: true,
          }).el,
          ...(rest.length
            ? [this.threads.hidden(t, rest.length, need, nav)]
            : []),
        ];
      }
      // Folded, or behind a focused thread: nothing to draw or to move through.
      const list =
        only || (folded && !collapsed)
          ? []
          : own.map((g) => {
              nav.group = `t:${threadKey(m, g.thread.slug)}`;
              if (collapsed) return this.threads.mark(t, m, g, connected, live);
              const { el, active } = this.threads.row(t, m, g, {
                ...common,
                width: width - 16 - (solo ? 0 : NEST),
              });
              return { el: nest(el), active, group: nav.group };
            });
      const waiting = !own.length && !mine.length && loading(m);
      const other =
        !collapsed &&
        (only || !folded) &&
        (own.length || mine.length || (connected && !waiting));
      if (other && !own.length && connected)
        list.push({ el: nest(div().pl(8).child(empty)) });
      const from = list.length;
      if (other) {
        nav.group = `others-${m ?? ""}`;
        const { el, active } = this.threads.scratch(
          t,
          m,
          mine.map((r) => r.w),
          live,
          nav,
          {
            ...common,
            branch: (s) => gitOf(s)?.branch,
            width: width - 16 - (only || solo ? 0 : NEST),
          },
        );
        list.push({ el: nest(el), active, group: nav.group });
      }
      if (!other && !folded)
        list.push(
          ...(mine.length
            ? mine.map((r) => ({
                el: collapsed ? draw(r) : nest(div().pl(8).child(draw(r))),
                active: r.w.active,
              }))
            : own.length || !connected
              ? []
              : [
                  {
                    el: loading(m)
                      ? loadingRow(m)
                      : collapsed
                        ? cell(empty)
                        : nest(div().pl(8).child(empty)),
                  },
                ]),
        );
      if (only) {
        this.focusView.push(...list.slice(from).map((r) => r.el));
        focusNav = [...nav.items];
      } // a copy: the next machines add theirs to nav.items
      const heads = solo ? [] : [nav.ring(t, hid, cell(head))];
      list.forEach((r, i) => {
        if (r.group)
          childAt.set(r.group, before + heads.length + guidance.length + i);
      });
      childAt.set(hid, before);
      const items = [
        ...heads,
        ...guidance,
        ...(folded ? [] : list.map((r) => r.el)),
      ];
      const first = folded ? -1 : list.findIndex((r) => r.active);
      if (first >= 0)
        this.activeAt = before + heads.length + guidance.length + first;
      before += items.length;
      return items;
    });
    if (focusNav) nav.items = focusNav;
    return rows_;
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji
      ? name.slice(emoji.length).trim().toLowerCase()
      : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) =>
        el.child(
          div().min_w(0).max_w(110).truncate().tooltip(where).child(where),
        ),
      )
      .when(g.ahead > 0, (el) =>
        el.child(div().flex_none().child(`\u2191${g.ahead}`)),
      )
      .when(g.behind > 0, (el) =>
        el.child(div().flex_none().child(`\u2193${g.behind}`)),
      );
  }

  // `plain`: under threads, only its name, tabs and agents.
  row({ w, i, g, tree }, t, fill, fromIndex, sp, live, plain) {
    const on = w.active;
    const emoji = EMOJI.exec(w.name)?.[0];
    const letters = lettersOn();
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(tree ? 28 : 30)
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) =>
        el.opacity(0.5),
      )
      .when(
        this.pressed !== null && this.over === w.id && this.pressed !== w.id,
        (el) =>
          el.child(
            div()
              .absolute()
              .left(0)
              .right(0)
              .h(2)
              .bg(t.accent)
              .when(fromIndex < i, (line) => line.bottom(0))
              .when(fromIndex > i, (line) => line.top(0)),
          ),
      )
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const source = sp.find((s) => s.id === this.pressed);
        const over =
          source && (source.machine ?? null) === (w.machine ?? null)
            ? w.id
            : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex((s) => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), (el) =>
            el
              .pl(22)
              .child(
                svg("mods/workspace-chrome/branch.svg")
                  .size(13)
                  .flex_none()
                  .text_color(t.dim),
              ),
          )
          .when(!tree && letters, (el) =>
            el.child(letterMark(w.name, fill, 18, 10.5)),
          )
          .when(!tree && !letters && (!plain || emoji), (el) =>
            el.child(
              h_flex()
                .w(15)
                .flex_none()
                .items_center()
                .justify_center()
                .child(
                  emoji
                    ? div().text_size(13).child(emoji)
                    : div().size(9).rounded(3).bg(fill),
                ),
            ),
          )
          .child(
            div()
              .flex_initial()
              .min_w(SIDE_MIN)
              .truncate()
              .text_color(on ? t.foreground : t.muted)
              .child(
                emoji && !tree
                  ? w.name.slice(emoji.length).trimStart()
                  : w.name,
              ),
          )
          .child(
            g && !plain ? this.gitTail(g, tree, w.name, t) : div().flex_1(),
          )
          .children(
            [
              marks(t, fill, w, this.splits, live.get(w.id) ?? [], 4)?.el,
            ].filter(Boolean),
          )
          .children(
            (live.get(w.id) ?? []).slice(0, 4).map((a) => small(a, 20, t)),
          ),
      );
  }

  compact({ w }, t, fill) {
    const emoji = EMOJI.exec(w.name)?.[0];
    return railCell(
      h_flex()
        .id(`space-${w.id}`)
        .relative()
        .w(RAIL_CELL)
        .h(26)
        .rounded(6)
        .justify_center()
        .items_center()
        .when(w.active, (el) => el.bg(t.selected))
        .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(() => run("space.select", { id: w.id }))
        .on_mouse_down("right", () => this.menu(w))
        .tooltip(w.name)
        // The same mark as the open list (the color dot a size up), so a folded space is still recognised.
        .child(
          lettersOn()
            ? letterMark(w.name, fill, 18, 10.5)
            : emoji
              ? div().text_size(14).child(emoji)
              : div()
                  .size(12)
                  .rounded(4)
                  .bg(fill)
                  .opacity(w.active ? 1 : 0.75),
        )
        .child(
          div()
            .absolute()
            .right(2)
            .text_size(10)
            .text_color(tone(t, w.status))
            .child(glyph(w.status)),
        ),
    );
  }

  rows(t, collapsed, sp, width) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    // Absent spaces can be on a machine whose layout has not loaded yet.
    if (
      sp.length &&
      this.machinesLoaded &&
      ms.length &&
      ms.every((m) => m.layout === "ready") &&
      this.machines.every(
        (m) =>
          m.state === "connected" && ms.some((slot) => slot.name === m.name),
      )
    ) {
      const ids = new Set(sp.map((p) => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors))
      if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts)
        if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);
    const out = this.grouped(t, collapsed, sp, ms, colors, width);
    // The cursor's row is gone (folded, closed): draw again with it on the next one.
    return !collapsed && this.nav.on && this.nav.settle()
      ? this.grouped(t, collapsed, sp, ms, colors, width)
      : out;
  }
}
