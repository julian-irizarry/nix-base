// The keyboard in the thread list. ctrl-h from the leftmost pane lands here (mod.json "focusable").
// Rows are added as they're drawn, so the order here is the order on screen.
import { div } from "gpui-kit";
import { checking, panes, run } from "herdr";
import { focusOn, focused } from "./threads.js";

const HERE = Symbol.for("threads-side.nav");
// The list's own Nav, for the copy of the mod that gets the thread keys.
export const nav = () => globalThis[HERE] ?? null;
export const toPane = () => {
  const p = panes().find((p) => p.focused);
  if (p) run("pane.focus", { pane: p.pane });
};

export class Nav {
  constructor(cx, threads) {
    this.threads = threads;
    this.handle = cx.focus_handle();
    this.items = []; // { id, group, parent, key, active, isOpen, open, close, go, add }
    this.cursor = null;
    this.took = 0;
    if (!checking()) globalThis[HERE] = this;
  }

  get on() {
    return this.handle.is_focused();
  }
  // True too just after it acted: the other copy may look only then.
  get busy() {
    return this.on || Date.now() - this.took < 50;
  }

  add(item) {
    this.items.push({ ...item, group: this.group });
  }

  // The cursor: a soft fill on a row, or with `hue` the edge of a whole open card.
  ring(t, id, el, hue) {
    if (!this.drawn || this.cursor !== id) return el;
    const over = div().absolute().left(0).right(0).top(0).bottom(0);
    return el
      .relative()
      .child(
        hue
          ? over.rounded(12).border(1.5).border_color(hue)
          : over.rounded(8).bg(t.foreground).opacity(0.12),
      );
  }

  // The row under the cursor went away: its parent, else whatever is in its place. True if it moved.
  settle() {
    const at = this.items.findIndex((i) => i.id === this.cursor);
    if (at >= 0) {
      this.at = at;
      this.parent = this.items[at].parent;
      return false;
    }
    if (!this.items.length) return false;
    if (this.cursor === null) {
      this.start();
      return true;
    } // it came in while folded, with no rows yet
    const up = this.items.find((i) => i.id === this.parent);
    this.cursor = (
      up ?? this.items[Math.min(this.at ?? 0, this.items.length - 1)]
    ).id;
    return true;
  }

  start() {
    this.cursor =
      (this.items.findLast((i) => i.active) ?? this.items[0])?.id ?? null;
  }

  enter() {
    this.start();
    this.handle.focus();
  }

  leave(cx) {
    this.took = Date.now();
    toPane();
    this.soon(cx);
  }
  // Losing the keyboard doesn't redraw a mod, so look again once it has moved (and on the list's own timer).
  soon(cx) {
    cx.timer.after(40, (cx) => cx.notify());
  }
  get stale() {
    return this.on !== this.drawn;
  }

  move(by) {
    const at = this.items.findIndex((i) => i.id === this.cursor);
    this.cursor =
      this.items[Math.max(0, Math.min(this.items.length - 1, at + by))]?.id ??
      null;
  }

  // Commands reach every copy of the mod; this one takes them only while it has the keyboard.
  command(name, cx) {
    if (!this.on || globalThis.threadsOverlay) return;
    if (name === "go-right") this.leave(cx);
    else if (name === "go-down" || name === "go-up") {
      this.took = Date.now();
      this.move(name === "go-down" ? 1 : -1);
    } else if (name === "zoom") {
      this.took = Date.now();
      this.zoom(cx);
    }
  }

  // Only the cursor's thread, or all of them again. The keyboard stays here.
  zoom(cx) {
    const item = this.items.find((i) => i.id === this.cursor);
    if (focused()) {
      focusOn(null);
      return;
    }
    if (!item?.key) return;
    const top = this.items.find((i) => i.id === `thread-${item.key}`);
    this.cursor = top.id;
    if (!top.active) top.go(cx);
    this.threads.expand(item.key);
    focusOn(item.key);
    cx.timer.after(80, (cx) => {
      this.handle.focus();
      cx.notify();
    });
  }

  key(e, cx) {
    const m = e.modifiers;
    if (m.control || m.alt || m.platform) return;
    const item = this.items.find((i) => i.id === this.cursor),
      k = e.key;
    if (k === "j" || k === "down") this.move(1);
    else if (k === "k" || k === "up") this.move(-1);
    else if (k === "h" || k === "left") {
      if (item?.isOpen && item.close) item.close(cx);
      else if (this.items.some((i) => i.id === item?.parent))
        this.cursor = item.parent;
    } else if (k === "l" || k === "right") {
      if (item?.isOpen) this.move(1);
      else item?.open?.(cx);
    } else if (k === "a") {
      // a worktree in the cursor's thread, or a space in its Spaces
      const add =
        item?.add ?? this.items.find((i) => i.id === item?.parent)?.add;
      if (!add) return;
      add(cx);
    } else if (k === "space") (item?.isOpen ? item.close : item?.open)?.(cx);
    else if (k === "enter") {
      item?.go?.(cx);
      if (item?.stays) return this.done(cx);
      this.took = Date.now();
      cx.timer.after(80, (cx) => {
        toPane();
        this.soon(cx);
      });
    } else if (k === "escape") this.leave(cx);
    else return;
    this.done(cx);
  }

  done(cx) {
    cx.stop_propagation?.();
    this.reveal?.();
    cx.notify();
  }
}
