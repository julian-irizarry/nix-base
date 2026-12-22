// Add worktree: pick a repo on the thread's machine, get a worktree of it in the thread, and land in it.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { closeOverlay, exec, openOverlay, props, run, setShared } from "herdr";
import { icon } from "./menus.js";
import { freeKey, match, slotOf } from "./model.js";
import { RED } from "./puppet.js";

// `slug`, or the thread that `folder` is in.
export const addWorktree = ({ machine, slug, folder }) =>
  openOverlay({
    mod: "threads-side",
    kind: "dialog",
    width: 560,
    height: 420,
    props: { add: { machine: machine ?? null, slug, folder } },
  });

export class WorktreePicker {
  constructor({ machine, slug, folder }, cx) {
    this.machine = machine;
    this.repos = null;
    this.thread = null;
    this.at = 0;
    this.busy = null;
    this.error = null;
    this.focus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Pick a repo" });
    this.input.on("change", (_e, cx) => {
      this.at = 0;
      this.error = null;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.add(this.shown()[this.at], cx));
    this.input.focus();
    cx.spawn(async (cx) => {
      try {
        const [threads, repos] = await Promise.all([
          this.ask(["list", "--json"]),
          this.ask(["repos", "--json"]),
        ]);
        this.thread =
          threads.find((x) =>
            slug ? x.slug === slug : x.root && slotOf(x, folder) !== null,
          ) ?? null;
        this.repos = repos;
        if (!this.thread)
          this.error =
            "This space isn't in a thread. Open the thread first, then add a worktree.";
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  async ask(args) {
    const r = await exec("thread", args, { on: this.machine, timeout: 120000 });
    let reply;
    try {
      reply = JSON.parse(r.stdout);
    } catch {
      throw new Error(r.stderr.trim() || "The thread command gave no answer");
    }
    if (!reply.ok)
      throw new Error(reply.error?.message ?? "The thread command failed");
    return reply.data;
  }

  shown() {
    const q = this.input.value().trim();
    if (!this.thread || !this.repos) return [];
    if (!q) return this.repos;
    return this.repos
      .map((r) => [match(q, { title: r.name }), r])
      .filter((x) => x[0])
      .sort((a, b) => b[0] - a[0])
      .map((x) => x[1]);
  }

  add(repo, cx) {
    if (!repo || this.busy) return;
    const key = freeKey(repo.name, this.thread.checkouts ?? []);
    this.busy = `Adding ${key}…`;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const made = await this.ask([
          "add",
          "--json",
          "--thread",
          this.thread.slug,
          "--key",
          key,
          "--",
          repo.name,
        ]);
        setShared("threads.changed", Date.now());
        run("space.new", {
          name: key,
          folder: made.path,
          machine: this.machine ?? "",
        });
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.input.focus();
      }
      this.busy = null;
      cx.notify();
    });
  }

  move(by) {
    this.at = Math.max(0, Math.min(this.shown().length - 1, this.at + by));
    this.scroll.scroll_to_item(this.at);
  }

  // ctrl-j and ctrl-k, which the layout binds
  command(name) {
    const by = { "go-down": 1, "go-up": -1 }[name];
    if (by) this.move(by);
  }

  render(t) {
    const list = this.shown(),
      taken = this.thread?.checkouts ?? [],
      note = this.error ?? this.busy;
    return v_flex()
      .id("add-worktree")
      .track_focus(this.focus)
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .p(20)
      .gap(14)
      .on_key_down((e, cx) => {
        if (e.key !== "down" && e.key !== "up") return;
        this.move(e.key === "down" ? 1 : -1);
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        h_flex()
          .flex_none()
          .gap(8)
          .items_center()
          .text_size(14)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_color(t.foreground)
              .font_medium()
              .child(
                this.thread
                  ? `Add a worktree to ${this.thread.title ?? this.thread.slug}`
                  : "Add a worktree",
              ),
          )
          .child(
            h_flex()
              .flex_none()
              .gap(6)
              .items_center()
              .text_size(12)
              .text_color(t.dim)
              .child(icon(this.machine ? "server" : "monitor", 12))
              .child(this.machine ?? "This computer"),
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .h(44)
          .px(14)
          .gap(11)
          .rounded(11)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .items_center()
          .child(icon("search", 15).text_color(t.dim))
          .child(
            Input.new(this.input)
              .flex_1()
              .h_full()
              .text_size(14.5)
              .text_color(t.foreground),
          ),
      )
      .when(Boolean(note), (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(13)
            .text_color(this.error ? RED : t.muted)
            .child(note ?? ""),
        ),
      )
      .child(
        v_flex()
          .id("add-repos")
          .flex_1()
          .min_h(0)
          .gap(2)
          .overflow_y_scrollbar()
          .mode("hover")
          .track_scroll(this.scroll)
          .children(
            list.map((r, i) =>
              h_flex()
                .id(`repo-${r.name}`)
                .h(38)
                .flex_none()
                .px(12)
                .gap(11)
                .items_center()
                .rounded(8)
                .cursor_pointer()
                .when(i === this.at, (el) => el.bg(t.selected))
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.add(r, cx))
                .child(icon("git-branch", 14).text_color(t.dim))
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(14)
                    .text_color(t.foreground)
                    .child(r.name),
                )
                .when(taken.includes(r.name), (el) =>
                  el.child(
                    div()
                      .flex_none()
                      .text_size(12)
                      .text_color(t.dim)
                      .child(`already here, adds ${freeKey(r.name, taken)}`),
                  ),
                ),
            ),
          )
          .when(!list.length && !this.error, (el) =>
            el.child(
              div()
                .px(12)
                .text_size(13)
                .text_color(t.dim)
                .child(this.repos ? "No repo matches" : "Looking for repos…"),
            ),
          ),
      );
  }
}
