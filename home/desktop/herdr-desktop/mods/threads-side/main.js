import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import {
  checking,
  nextCommand,
  keys,
  layout,
  props,
  run,
  spaces,
  theme,
  updates,
  window,
} from "herdr";
import { SidebarMenu, formatShortcut, icon } from "./menus.js";
import { Switcher } from "./switch.js";
import { WorktreePicker } from "./add.js";
import { Keys } from "./keys.js";
import { toPane } from "./nav.js";
import { SpaceList } from "./spaces.js";
import { Status } from "./status.js";
import { newThread } from "./threads.js";
import {
  SIDEBAR,
  DEFAULT_SIDEBAR_WIDTH,
  expanded,
  findNode,
  sidebarMode,
  rememberWidth,
  toggleSidebar,
} from "./sidebar.js";

export default class SheetSide extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu) this.menu = new SidebarMenu(options, cx);
    else if (options?.add) this.switcher = new WorktreePicker(options.add, cx);
    else if (options?.overlay) this.switcher = new Switcher(options, cx);
    this.over = this.menu ?? this.switcher;
    if (this.over) {
      if (checking()) return;
      globalThis.threadsOverlay = this.over; // while it's open, ctrl-hjkl is its, not the pane's below
      this.commands(cx, (name, cx) => this.over.command(name, cx));
      return;
    }
    this.part = options?.part ?? "spaces";
    const persist = !checking();
    if (this.part === "keys") {
      this.keys = new Keys(cx, persist);
      return;
    }
    if (this.part === "status") this.status = new Status(cx, persist);
    // Nothing to do here with the keyboard, so hand it back.
    if (this.part !== "spaces" && persist)
      this.commands(cx, (name) => {
        if (name === "focus") toPane();
      });
    if (this.part === "spaces") {
      this.spaces = new SpaceList(cx, persist);
      this.scroll = ScrollHandle.new();
      const nav = this.spaces.nav;
      nav.reveal = () => {
        const at = this.spaces.childAt?.get(
          nav.items.find((i) => i.id === nav.cursor)?.group,
        );
        if (at !== undefined && !this.spaces.focusView)
          this.scroll.scroll_to_item(at);
      };
      if (persist)
        this.commands(cx, (command, cx) => {
          if (command === "focus") {
            if (this.narrow) toggleSidebar();
            nav.enter();
            nav.reveal();
          } else nav.command(command, cx);
        });
    }
  }

  // A throw would end the loop, and no key would reach this copy again.
  commands(cx, act) {
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        try {
          act(command, cx);
        } catch (e) {
          console.error(`threads-side ${command}: ${e?.message ?? e}`);
        }
        cx.notify();
      }
    });
  }

  close() {
    if (this.over && globalThis.threadsOverlay === this.over)
      globalThis.threadsOverlay = null;
  }

  button(t, id, glyph, label, action) {
    return h_flex()
      .id(id)
      .size(26)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(7)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer()
      .tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(icon(glyph, 15));
  }

  search(t, mac, width) {
    const hint = formatShortcut(
      keys().find((k) => k.section === "global" && k.action === "app.palette")
        ?.keys,
      mac,
    );
    return h_flex()
      .id("sheet-search")
      .h(28)
      .flex_1()
      .min_w(0)
      .items_center()
      .px(9)
      .gap(8)
      .rounded(7)
      .bg(t.hover)
      .text_color(t.dim)
      .hover((s) => s.bg(t.selected).text_color(t.foreground))
      .cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => run("app.palette"))
      .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(12.5)
          .child("Search or run"),
      )
      .when(Boolean(hint) && width >= 210, (el) =>
        el.child(div().flex_none().text_size(11).child(hint)),
      );
  }

  top(t, narrow, mac, width) {
    const label = narrow
      ? "Expand sidebar"
      : sidebarMode() === "hide"
        ? "Hide sidebar"
        : "Fold sidebar";
    const toggle = this.button(
      t,
      "sheet-sidebar-toggle",
      "sidebar",
      label,
      toggleSidebar,
    );
    const hasLights = mac && !window()?.fullscreen;
    if (narrow) {
      // The bottom expand button stays clear of the native title bar at any zoom.
      const rail = h_flex().size_full().justify_center();
      return hasLights && window()?.titlebar === "none"
        ? rail
        : rail.pt(11).items_center().child(toggle);
    }

    // The window buttons take this row's left side, so the search field sits under them.
    // pt(11): the row's middle meets the tab labels' (46 - 35/2), one line across the top.
    if (hasLights)
      return h_flex()
        .size_full()
        .pt(11)
        .pr(8)
        .items_center()
        .justify_end()
        .child(toggle);
    return h_flex()
      .size_full()
      .pt(11)
      .pl(10)
      .pr(8)
      .gap(3)
      .items_center()
      .child(this.search(t, mac, width))
      .child(toggle);
  }

  heading(t, title) {
    return h_flex()
      .h(30)
      .flex_none()
      .px(8)
      .items_center()
      .justify_between()
      .text_size(12.5)
      .font_medium()
      .text_color(t.muted)
      .child(title);
  }

  footer(t, narrow) {
    const add = () => run("mod.open", { name: "machine-add" });
    const settings = this.button(
      t,
      "sheet-settings",
      "settings",
      "Settings",
      () => run("app.settings"),
    )
      .relative()
      .when(Boolean(updates().app.ready), (el) =>
        el.child(
          div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent),
        ),
      );
    if (narrow)
      return h_flex()
        .size_full()
        .items_center()
        .justify_center()
        .child(
          this.button(t, "sheet-machines", "plus", "Add machine", add).w(22),
        )
        .child(settings.w(22));

    // A hairline, so a long list ends here instead of running into the footer.
    return h_flex()
      .size_full()
      .px(8)
      .items_center()
      .justify_between()
      .border_t(1)
      .border_color(t.border)
      .child(
        h_flex()
          .id("sheet-machines")
          .h(28)
          .px(8)
          .gap(8)
          .items_center()
          .rounded(7)
          .text_size(12.5)
          .text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer()
          .on_click(add)
          .child(icon("plus", 15))
          .child("Add machine"),
      )
      .child(settings);
  }

  revealSpace() {
    if (this.spaces.activeAt >= 0)
      this.scroll.scroll_to_item(this.spaces.activeAt);
  }

  cancelSpaceDrag(cx) {
    if (this.spaces.pressed === null && !this.spaces.threads.drag) return;
    this.spaces.pressed = this.spaces.over = this.spaces.threads.drag = null;
    cx.notify();
  }

  spaceList(t, narrow, mac, width) {
    const searchRow = mac && !narrow && !window()?.fullscreen;
    const allSpaces = spaces();
    const spaceRows = this.spaces.rows(t, narrow, allSpaces, width);
    const active = allSpaces.find((s) => s.active)?.id;
    if (
      active !== this.revealed ||
      this.spaces.activeAt !== this.revealedAt ||
      this.narrow !== narrow
    ) {
      this.revealed = active;
      this.revealedAt = this.spaces.activeAt;
      this.narrow = narrow;
      this.revealSpace();
    }
    return v_flex()
      .relative()
      .size_full()
      .min_h(0)
      .text_size(13)
      .child(
        div()
          .absolute()
          .left(0)
          .top(0)
          .size(1)
          .track_focus(this.spaces.nav.handle)
          .on_key_down((e, cx) => this.spaces.nav.key(e, cx)),
      )
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
      })
      .when(searchRow, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .px(8)
            .child(this.search(t, mac, width)),
        ),
      )
      .child(
        this.heading(t, narrow ? "" : "Threads")
          .mt(1)
          .mx(narrow ? 0 : 8)
          .when(narrow, (el) => el.justify_center().px(0))
          .child(
            h_flex()
              .when(!narrow, (el) =>
                el.child(
                  this.button(
                    t,
                    "sheet-all-threads",
                    "search",
                    "Find a thread",
                    () => run("mod.open", { name: "threads-side" }),
                  ),
                ),
              )
              .child(
                this.button(t, "sheet-new-thread", "plus", "New thread", () =>
                  newThread(spaces().find((s) => s.active)?.machine ?? null),
                ),
              ),
          ),
      )
      .when(Boolean(this.spaces.focusView), (el) =>
        el.child(
          v_flex()
            .id("sheet-focus")
            .flex_1()
            .min_h(0)
            .px(8)
            .pb(8)
            .on_mouse_down("left", (e, cx) => this.spaces.threads.second(e, cx))
            .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
            .children(this.spaces.focusView ?? []),
        ),
      )
      .when(!this.spaces.focusView, (el) =>
        el.child(
          v_flex()
            .id("sheet-spaces")
            .flex_1()
            .min_h(0)
            .px(narrow ? 0 : 8)
            .overflow_y_scrollbar()
            .mode("hover")
            .track_scroll(this.scroll)
            .on_size_change((_size, cx) => {
              if (this.spaces.activeAt < 0) return;
              this.revealSpace();
              cx.notify();
            })
            .on_mouse_down("left", (e, cx) => this.spaces.threads.second(e, cx))
            .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
            .children(spaceRows),
        ),
      );
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.menu.render(t);
    if (this.switcher) return this.switcher.render(t);
    if (this.keys) return this.keys.render();
    if (this.status) return this.status.render(t, cx);
    const root = layout();
    const node = findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);
    if (this.part === "top") rememberWidth(root, node);
    switch (this.part) {
      case "top":
        return this.top(t, narrow, window()?.platform === "macos", width);
      case "foot":
        return this.footer(t, narrow);
      default:
        return this.spaces
          ? this.spaceList(t, narrow, window()?.platform === "macos", width)
          : div().size_full();
    }
  }
}
