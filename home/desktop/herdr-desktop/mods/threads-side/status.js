// Right of the tabs, like the WezTerm bar: how busy the shown space's machine is, and where you are (an ssh counts).
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, panes, readTextFile, spaces, window } from "herdr";
import { icon } from "./menus.js";
import { Hosts, load } from "./model.js";

const EVERY = 5000,
  LOCAL = "#ff9da4",
  AWAY = ["#9ccfd8", "#c4a7e7", "#f6c177"],
  INK = "#17181a";
const colorOf = (name) =>
  AWAY[[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % AWAY.length];

// Where the keyboard goes: an ssh in the focused pane counts.
function here(hosts) {
  const machine = spaces().find((s) => s.active)?.machine ?? null,
    on = panes().find((p) => p.focused);
  if (on?.program?.key !== "ssh") return { machine, name: machine ?? "local" };
  return { machine, name: hosts.of[on.terminal] ?? "ssh", ssh: on.terminal };
}

export class Status {
  constructor(cx, persist) {
    this.last = {}; // machine -> the last /proc/stat line
    this.busy = {}; // machine -> percent
    this.hosts = new Hosts();
    if (!persist) return;
    this.sample(cx);
    cx.timer.every(EVERY, (cx) => this.sample(cx));
  }

  sample(cx) {
    if (this.asking || !window()?.visible) return;
    const { machine, ssh } = here(this.hosts),
      key = machine ?? "",
      now = Date.now();
    const due = this.hosts.due(
      panes()
        .filter((p) => p.terminal && p.program?.key === "ssh")
        .map((p) => p.terminal),
      now,
    );
    const ask = ssh && due.includes(ssh);
    // Beside another window, a third as often.
    const wait = EVERY * (window()?.active ? 1 : 3) - 500;
    const read =
      this.busy[key] == null ||
      key !== this.sampled?.key ||
      now - this.sampled.at >= wait;
    if (!ask && !read) return;
    this.asking = true;
    cx.spawn(async (cx) => {
      let changed = false;
      if (read) {
        let stat = null;
        try {
          stat =
            (await readTextFile("/proc/stat", { on: machine }))?.split(
              "\n",
            )[0] ?? null;
        } catch {} // unreachable, or no /proc
        const busy = stat ? load(this.last[key], stat) : null;
        this.last[key] = stat;
        this.sampled = { key, at: now };
        changed = busy !== this.busy[key];
        this.busy[key] = busy;
      }
      if (ask) {
        let argv = null;
        try {
          argv = JSON.parse(
            (await exec("hc", ["get", ssh, "--json"], { timeout: 4000 }))
              .stdout,
          ).foreground?.argv;
        } catch {}
        changed = this.hosts.got(ssh, argv, Date.now()) || changed;
      }
      this.asking = false;
      if (changed) cx.notify();
    });
  }

  render(t, cx) {
    const { machine, name, ssh } = here(this.hosts),
      busy = this.busy[machine ?? ""],
      color = name === "local" ? LOCAL : colorOf(name);
    const at = `${machine} ${ssh}`;
    if (this.shown !== at) {
      if (this.shown) cx.timer.after(50, (cx) => this.sample(cx));
      this.shown = at;
    } // don't wait for the next round
    return h_flex()
      .size_full()
      .pr(12)
      .pt(5)
      .gap(10)
      .items_center()
      .justify_end()
      .text_size(12)
      .when(busy !== null && busy !== undefined, (el) =>
        el.child(
          h_flex()
            .id("status-cpu")
            .flex_none()
            .gap(5)
            .items_center()
            .text_color(busy >= 80 ? t.foreground : t.dim)
            .tooltip(`CPU on ${machine ?? "this computer"}`)
            .child(icon("cpu", 13))
            .child(div().w(28).child(`${busy}%`)),
        ),
      )
      .child(
        h_flex()
          .id("status-machine")
          .h(22)
          .min_w(0)
          .px(8)
          .gap(6)
          .items_center()
          .rounded(6)
          .bg(color)
          .text_color(INK)
          .font_semibold()
          .tooltip(
            ssh
              ? `ssh to ${name}`
              : machine
                ? `This space is on ${machine}`
                : "This space is on this computer",
          )
          .child(icon(name === "local" ? "monitor" : "server", 12))
          .child(div().min_w(0).truncate().child(name)),
      );
  }
}
