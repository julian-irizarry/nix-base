// copy_on_select copies a terminal's mouse selection on release and shows
// nothing. As the herdr TUI does: when a press and release outside the tab bar
// leave a new selection in the focused terminal, clear it and post a notice.
// The release handler only observes, so the app can copy after it runs: wait
// a moment before the selection is cleared.

import { focused, notify, run, settings } from "herdr";

const COPY_WAIT_MS = 50;

const selectionOf = (f) =>
  f?.terminal && f.selection ? JSON.stringify([f.terminal, f.selection]) : null;

export class CopyNotice {
  constructor() {
    // The selection at the press, or undefined after a press on the tab bar
    // itself (a press there doesn't reach press()).
    this.before = undefined;
  }

  // From on_mouse_down_out, which runs before the terminal gets the press
  // (any button: only a left press counts, as only a left release ends it).
  press(e) {
    if (e.button !== "left") return;
    this.before = selectionOf(focused());
  }

  // From on_window_mouse_up("left"). A selection the same as at the press is
  // not new: a drag in the sidebar, a click on a mod.
  release(cx) {
    const before = this.before;
    this.before = undefined;
    const made = selectionOf(focused());
    if (before === undefined || !made || made === before) return;
    if (settings().copy_on_select === false) return;
    cx.timer.after(COPY_WAIT_MS, () => {
      const f = focused();
      if (selectionOf(f) !== made) return;
      // No terminal: the one commands reach, also a shown or peeked one.
      run("terminal.clear_selection");
      notify({ title: "Copied to clipboard", level: "success", timeout: 1500 });
    });
  }
}
