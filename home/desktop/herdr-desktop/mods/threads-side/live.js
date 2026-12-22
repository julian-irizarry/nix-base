// The agents in each space, helpers without a pane included.
import { agents, panes, run, spaces, terminals } from "herdr";
import { moodOf, settled } from "./model.js";

// Keep the same title rules as the shipped Agents list.
const clean = (s) =>
  (s ?? "")
    .replace(
      /^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u,
      "",
    )
    .trim();

function labelsFor(list) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (
      !lead ||
      (!lead.program?.agent &&
        (pane.program?.agent || (!lead.focused && pane.focused)))
    )
      leads.set(pane.tab, pane);
  }
  const tabs = new Map(
    spaces()
      .flatMap((s) => s.tabs)
      .map((tab) => [tab.id, tab]),
  );
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  const labels = new Map();
  const seen = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = counts.get(a.tab) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test(
      (lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""),
    );
    const telling =
      live &&
      live !== (lead?.terminal ?? lead?.address) &&
      live !== program &&
      !path &&
      !live.includes("@") &&
      live.toLowerCase() !== lead?.program?.key;
    const label = tab
      ? (tab.name === program || !tab.named || many) && telling
        ? live
        : tab.name
      : a.title || a.program?.name || "";
    const detail = /^\d+$/.test(label) ? null : label;
    const key = JSON.stringify([a.space_name, detail]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    labels.set(a.address, { label, detail, key });
  }
  for (const entry of labels.values()) {
    if (entry.detail === null && seen.get(entry.key) > 1)
      entry.detail = entry.label;
  }
  return labels;
}

const kindOf = (program, app) =>
  /claude/i.test(`${program?.key ?? ""} ${app ?? ""}`) ? "claude" : "robot";

// space id -> [{ address, title, mood, since, kind, program, focused, open() }]
export function liveAgents(now) {
  const list = agents(),
    labels = labelsFor(list),
    out = new Map(),
    home = new Map();
  const add = (space, agent) => {
    agent.settled = settled(agent.mood, agent.since, now);
    home.set(agent.address, space);
    out.set(space, [...(out.get(space) ?? []), agent]);
  };
  for (const a of list)
    add(a.space, {
      address: a.address,
      title: labels.get(a.address)?.detail ?? a.program?.name ?? "Agent",
      mood: moodOf(a.status, a.since, now),
      since: a.since,
      kind: kindOf(a.program, a.app),
      program: a.program,
      focused: a.focused,
      pane: a.pane,
      tab: a.tab,
      open: () => run("pane.focus", { pane: a.pane }),
    });
  // Helpers can start helpers, so look again while any found a home.
  let rest = terminals().filter(
    (k) => k.state === "live" && k.parent && k.status && !home.has(k.address),
  );
  for (let found = true; found;) {
    found = false;
    rest = rest.filter((k) => {
      if (!home.has(k.parent)) return true;
      add(home.get(k.parent), {
        address: k.address,
        title: k.name || k.template || k.program?.name || k.address,
        mood: moodOf(k.status, k.since, now),
        since: k.since ?? null,
        kind: kindOf(k.program, k.app),
        program: k.program,
        focused: false,
        open: () => run("terminal.peek", { terminal: k.address }),
      });
      found = true;
      return false;
    });
  }
  return out;
}
