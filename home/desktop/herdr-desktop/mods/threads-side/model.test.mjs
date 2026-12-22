import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("./model.js", import.meta.url), "utf8");
const {
  slotOf,
  group,
  resume,
  leadOf,
  arrange,
  moved,
  moodOf,
  most,
  age,
  parseDetails,
  DOZE,
  match,
  columns,
  settled,
  visit,
  jump,
  freeKey,
  cells,
  few,
  tabRoom,
  spare,
  sift,
  pack,
  load,
  sshHost,
  Hosts,
  jumpList,
} = await import(`data:text/javascript,${encodeURIComponent(src)}`);

const T = (slug, checkouts = [], created_at = "2026-12-01") => ({
  slug,
  root: `/t/${slug}`,
  checkouts,
  created_at,
});
const S = (id, folder) => ({ id, folder });

test("slotOf: root, worktree, deeper folders, siblings with a shared prefix", () => {
  const t = T("a", ["nix", "nix-alt"]);
  assert.equal(slotOf(t, "/t/a"), "");
  assert.equal(slotOf(t, "/t/a/"), "");
  assert.equal(slotOf(t, "/t/a/docs"), "");
  assert.equal(slotOf(t, "/t/a/nix"), "nix");
  assert.equal(slotOf(t, "/t/a/nix/home/cli"), "nix");
  assert.equal(slotOf(t, "/t/a/nix-alt"), "nix-alt");
  assert.equal(slotOf(t, "/t/ab"), null);
  assert.equal(slotOf(t, ""), null);
  assert.equal(
    slotOf({ slug: "broken", state: "unreadable" }, "/t/broken"),
    null,
  );
});

test("group: spaces land in slots, the rest are others, oldest thread first", () => {
  const { groups, others } = group(
    [
      T("b", [], "2026-12-02"),
      T("a", ["nix"], "2026-12-01"),
      { slug: "broken", state: "unreadable" },
    ],
    [S(1, "/home"), S(2, "/t/a/nix"), S(3, "/t/b"), S(4, "")],
  );
  assert.deepEqual(
    groups.map((g) => g.thread.slug),
    ["a", "b", "broken"],
  );
  assert.deepEqual(
    groups[0].slots.map((s) => [s.key, s.folder, s.spaces.map((x) => x.id)]),
    [
      ["", "/t/a", []],
      ["nix", "/t/a/nix", [2]],
    ],
  );
  assert.deepEqual(
    groups[1].slots[0].spaces.map((x) => x.id),
    [3],
  );
  assert.deepEqual(
    others.map((x) => x.id),
    [1, 4],
  );
});

test("group: the space opened exactly at a slot comes before deeper ones", () => {
  const { groups } = group([T("a")], [S(1, "/t/a/docs"), S(2, "/t/a")]);
  assert.deepEqual(
    groups[0].slots[0].spaces.map((x) => x.id),
    [2, 1],
  );
});

test("resume: last used, else root, else nothing", () => {
  const {
    groups: [g],
  } = group([T("a", ["nix"])], [S(1, "/t/a"), S(2, "/t/a/nix")]);
  assert.equal(resume(g, 2).id, 2);
  assert.equal(resume(g, 99).id, 1);
  const {
    groups: [only],
  } = group([T("a", ["nix"])], [S(2, "/t/a/nix")]);
  assert.equal(resume(only, undefined), null);
  assert.equal(
    resume(group([{ slug: "broken" }], []).groups[0], undefined),
    null,
  );
});

test("arrange: the person's order, new ones at the bottom, gone ones ignored", () => {
  assert.deepEqual(arrange(["a", "b", "c"]), ["a", "b", "c"]);
  assert.deepEqual(arrange(["a", "b", "c", "new"], ["c", "gone", "a", "b"]), [
    "c",
    "a",
    "b",
    "new",
  ]);
});

test("moved: down, up, and nowhere", () => {
  assert.deepEqual(moved(["a", "b", "c"], "a", "c"), ["b", "c", "a"]);
  assert.deepEqual(moved(["a", "b", "c"], "a", "b"), ["b", "a", "c"]);
  assert.deepEqual(moved(["a", "b", "c"], "c", "a"), ["c", "a", "b"]);
  assert.deepEqual(moved(["a", "b"], "a", "a"), ["a", "b"]);
  assert.deepEqual(moved(["a", "b"], "x", "a"), ["a", "b"]);
});

test("moodOf: idle is your turn for a while, then asleep", () => {
  const now = 1e12;
  assert.equal(moodOf("idle", now - 1000, now), "ready");
  assert.equal(moodOf("idle", now - DOZE, now), "idle");
  assert.equal(moodOf("idle", null, now), "idle");
  assert.equal(moodOf("working", now - DOZE * 9, now), "working");
  assert.equal(moodOf("error", now, now), "blocked");
});

test("most: urgent ones are kept, order isn't changed", () => {
  const list = ["idle", "working", "blocked", "idle"].map((mood, i) => ({
    mood,
    i,
  }));
  assert.deepEqual(
    most(list, 2).map((a) => a.i),
    [1, 2],
  );
  assert.equal(most(list, 4), list);
});

test("age and details", () => {
  assert.deepEqual(
    [0, 59, 61, 60 * 26].map((m) => age(m * 60000)),
    ["now", "59m", "1h", "1d"],
  );
  assert.deepEqual(
    parseDetails(
      "**Goal**: the `thread` CLI.\nnix\t 3 files changed, 318 insertions(+), 41 deletions(-)\nclean\t\n",
    ),
    {
      goal: "the thread CLI.",
      stats: { nix: { add: 318, del: 41 }, clean: { add: 0, del: 0 } },
    },
  );
  assert.deepEqual(parseDetails(""), { goal: "", stats: {} });
});

const steps = readFileSync(
  new URL("./steps.js", import.meta.url),
  "utf8",
).replace(/^import .*$/m, "");
const { toText, moves } = await import(
  `data:text/javascript,${encodeURIComponent(steps)}`
);

test("steps: every pose fits its canvas, and waiting agents hold still", () => {
  assert.equal(
    toText(
      {
        fill: [{ x: 0, y: 0, w: 2, h: 3 }],
        holes: [{ x: 1, y: 0, w: 1, h: 1 }],
      },
      1,
      0,
      4,
      4,
    ),
    " █▄ \n ▀▀ ",
  );
  for (const kind of ["claude", "robot"]) {
    for (const mood of ["ready", "idle"]) assert.equal(moves(kind, mood), null);
    for (const mood of ["working", "blocked"])
      for (const [pose, dx, dy] of moves(kind, mood))
        for (const r of pose.fill)
          assert.ok(
            r.x + dx >= 0 &&
              r.x + r.w + dx <= 22 &&
              r.y + dy >= 0 &&
              r.y + r.h + dy <= 14,
          );
  }
});

test("match: every word, typos of omission, and the title first", () => {
  const e = {
    title: "Homelab with OPNsense",
    slug: "homelab-opnsense",
    trees: ["nix-personal"],
    agents: ["Writing firewall rules"],
    goal: "Move the lab.",
    machine: "tower",
  };
  for (const q of ["home", "OPN", "hmlb", "nix pers", "firewall", "tower lab"])
    assert.ok(match(q, e) > 0, q);
  for (const q of ["zebra", "home zebra", "frwll"])
    assert.equal(match(q, e), 0, q);
  assert.ok(match("nix", { title: "Nix cleanup" }) > match("nix", e));
});

test("columns: by urgency, finished first among the quiet, archived apart", () => {
  const E = (title, moods, touched = 0, archived = false) => ({
    title,
    moods,
    touched,
    archived,
  });
  const got = columns([
    E("a", [], 5),
    E("b", ["idle", "blocked", "working"]),
    E("c", ["working"]),
    E("d", ["done"], 1),
    E("e", [], 9),
    E("f", ["ready"]),
    E("g", [], 1, true),
  ]);
  assert.deepEqual(
    got.map((c) => [c.id, c.items.map((x) => x.title).join("")]),
    [
      ["need", "b"],
      ["busy", "c"],
      ["quiet", "dfea"],
      ["archived", "g"],
    ],
  );
  assert.deepEqual(columns([]), []);
});

test("settled: a blocked agent hops for a minute", () => {
  assert.equal(settled("blocked", 1000, 2000), false);
  assert.equal(settled("blocked", 1000, 62000), true);
  assert.equal(settled("blocked", null, 1), true);
  assert.equal(settled("working", 1, 1e9), false);
});

test("jump list: back, forward, a new branch, and spaces that can't be shown", () => {
  let j = { list: [], at: -1 };
  for (const id of ["a", "b", "b", "tower/c", "d"]) j = visit(j, id);
  assert.deepEqual(j, { list: ["a", "b", "tower/c", "d"], at: 3 });
  const all = () => true,
    noTower = (id) => !id.startsWith("tower/");
  assert.equal(jump(j, 1, all), null);
  assert.equal(jump(j, -1, all).at, 2);
  assert.equal(jump(j, -1, noTower).at, 1);
  const back = jump(j, -1, noTower);
  assert.equal(visit(back, "b"), back);
  assert.equal(jump(back, 1, noTower).at, 3);
  assert.deepEqual(visit(back, "e"), { list: ["a", "b", "e"], at: 2 });
  assert.equal(jump({ list: ["a"], at: 0 }, -1, all), null);
  assert.equal(
    jump({ list: ["a", "x", "a"], at: 2 }, -1, (id) => id === "a"),
    null,
  );
  for (let i = 0; i < 300; i++) j = visit(j, `s${i}`);
  assert.deepEqual([j.list.length, j.at, j.list.at(-1)], [100, 99, "s299"]);
});

test("freeKey", () => {
  assert.equal(freeKey("api", []), "api");
  assert.equal(freeKey("api", ["api", "api-2"]), "api-3");
});

test("cells: splits inside splits, and panes without a size", () => {
  const B = (id, weight) => ({
    type: "block",
    id,
    ...(weight ? { size: { weight } } : {}),
  });
  assert.deepEqual(cells({ type: "row", children: [B("a")] }), [
    { pane: "a", x: 0, y: 0, w: 1, h: 1 },
  ]);
  assert.deepEqual(
    cells({
      type: "row",
      children: [
        B("a", 0.75),
        { type: "column", size: { weight: 0.25 }, children: [B("b"), B("c")] },
      ],
    }),
    [
      { pane: "a", x: 0, y: 0, w: 0.75, h: 1 },
      { pane: "b", x: 0.75, y: 0, w: 0.25, h: 0.5 },
      { pane: "c", x: 0.75, y: 0.5, w: 0.25, h: 0.5 },
    ],
  );
});

test("few: the shown tab and the ones that want you stay", () => {
  const tabs = [0, 1, 2, 3, 4].map((i) => ({
    i,
    active: i === 4,
    loud: i === 3,
  }));
  assert.deepEqual(
    few(tabs, 3).map((x) => x.i),
    [0, 3, 4],
  );
  assert.deepEqual(
    few(tabs, 1).map((x) => x.i),
    [3, 4],
  );
  assert.equal(few(tabs, 9).length, 5);
});

test("spare: a free color first, then the least used, and the old one when it's as good", () => {
  assert.equal(spare([], 8), 0);
  assert.equal(spare([0, 1, 3], 8), 2);
  assert.equal(spare([0, 1, 2, 0], 3), 1);
  assert.equal(spare([0, 1], 8, 5), 5);
  assert.equal(spare([0, 1, 5], 8, 5), 2);
  assert.equal(spare([0, 1, 2], 3, 2), 2);
});

const TREE = [
  {
    key: "t",
    kind: "thread",
    pick: true,
    text: "Homelab with OPNsense",
    also: ["tower"],
    kids: [
      {
        key: "w",
        kind: "space",
        pick: true,
        text: "nix-homelab",
        also: ["feat/vlan"],
        kids: [
          {
            key: "a",
            kind: "agent",
            pick: true,
            text: "Writing firewall rules",
          },
        ],
      },
      {
        key: "n",
        kind: "space",
        pick: true,
        text: "nix-base",
        kids: [{ key: "v", kind: "tab", pick: true, text: "nvim" }],
      },
    ],
  },
  {
    key: "s",
    kids: [{ key: "x", kind: "space", pick: true, text: "nix-base" }],
  },
];
const hits = (nodes) =>
  nodes.flatMap((n) => [...(n.hit ? [n.key] : []), ...hits(n.kids)]);

test("sift: narrows a tree, keeping what's above a match", () => {
  const got = (q) => hits(sift(q, TREE)).join("");
  assert.equal(got(""), "twanvx");
  assert.equal(got("nixb"), "nx");
  assert.equal(got("home fire"), "a");
  assert.equal(got("home"), "tw");
  assert.equal(got("tower nvim"), "v");
  assert.equal(got("zebra"), "");
  const [root] = sift("fire", TREE);
  assert.deepEqual(
    [root.hit, root.kids.length, root.kids[0].kids[0].marks],
    [false, 1, [8, 9, 10, 11]],
  );
  assert.equal(sift("vlan", TREE)[0].kids[0].note, "feat/vlan");
});

test("pack: each block goes to the shortest column", () => {
  assert.deepEqual(pack([50, 20, 10, 5], 2, 2), [
    [[0, 0]],
    [
      [1, 0],
      [2, 22],
      [3, 34],
    ],
  ]);
  assert.deepEqual(pack([5], 3), [[[0, 0]]]);
});

test("load: busy share between two samples", () => {
  assert.equal(load(undefined, "cpu  10 0 10 80 0 0 0 0 0 0"), null);
  assert.equal(
    load("cpu  10 0 10 80 0 0 0 0 0 0", "cpu  20 0 15 160 5 0 0 0 0 0"),
    15,
  );
  assert.equal(load("cpu  1 1 1 1 1", "cpu  1 1 1 1 1"), null);
});

test("sshHost: past options and their values", () => {
  for (const line of [
    "ssh tower",
    "ssh -p 22 me@tower ls -la",
    "ssh -tt -i key -o A=b tower",
    "ssh -vp 22 tower",
    "ssh -p22 ssh://me@tower:2222",
  ])
    assert.equal(sshHost(line.split(" ")), "tower", line);
  assert.equal(
    sshHost(["/bin/zsh", "-ic", "x", "/bin/zsh", "ssh", "tower"]),
    null,
  );
  assert.equal(sshHost(undefined), null);
});

test("sshHost: IPv6 keeps its colons, only a URL has a port", () => {
  for (const [arg, host] of [
    ["::1", "::1"],
    ["u@fe80::1", "fe80::1"],
    ["ssh://u@[fe80::1]:22", "fe80::1"],
    ["ssh://tower/", "tower"],
  ])
    assert.equal(sshHost(["ssh", arg]), host);
});

test("Hosts: asks soon until it knows, then now and then, and forgets a closed ssh", () => {
  const h = new Hosts(),
    shell = ["/bin/zsh", "-ic", "ssh"];
  assert.deepEqual(h.due(["a"], 0), ["a"]);
  assert.equal(h.got("a", shell, 0), false);
  assert.deepEqual([h.due(["a"], 1000), h.due(["a"], 2000)], [[], ["a"]]);
  assert.equal(h.got("a", ["ssh", "tower"], 2000), true);
  assert.deepEqual(
    [h.of.a, h.due(["a"], 9000), h.due(["a"], 32000)],
    ["tower", [], ["a"]],
  );
  assert.equal(h.got("a", ["ssh", "attic"], 32000), true);
  h.due([], 33000);
  assert.deepEqual([h.of.a, h.due(["a"], 33001)], [undefined, ["a"]]);
  for (let i = 0; i < 6; i++) h.got("b", null, 40000);
  assert.deepEqual([h.due(["b"], 45000), h.due(["b"], 70000)], [[], ["b"]]);
});

test("jumpList: anything else saved there is an empty list", () => {
  for (const bad of [undefined, null, 3, {}, { list: 1, at: 0 }, { list: [] }])
    assert.deepEqual(jumpList(bad), { list: [], at: -1 });
  assert.deepEqual(jumpList({ list: ["a"], at: 0 }), { list: ["a"], at: 0 });
});

test("tabRoom: a long name leaves fewer tab marks, never under two", () => {
  assert.equal(tabRoom(186, ["web"], 22), 6);
  assert.equal(tabRoom(186, ["web", "march-madness-auction"], 22), 2);
  assert.equal(tabRoom(60, ["march-madness-auction"], 22), 2);
  assert.equal(tabRoom(186, [], 22), 7);
});

test("leadOf: the first agent in root with a terminal of its own", () => {
  const g = {
    slots: [
      { key: "", spaces: [{ id: "r" }] },
      { key: "web", spaces: [{ id: "w" }] },
    ],
  };
  const helper = { address: "h" },
    boss = { address: "b", pane: "p1" },
    next = { address: "n", pane: "p2" };
  assert.equal(leadOf(g, new Map([["r", [helper, boss, next]]])), boss);
  assert.equal(leadOf(g, new Map([["r", [helper]]])), helper);
  assert.equal(leadOf(g, new Map([["w", [boss]]])), null);
  assert.equal(leadOf({ slots: [] }, new Map()), null);
});
