// The thread keys. A mod only gets its keys while a copy is on screen, so this one sits in the
// strip under the panes (part "keys" in layouts/threads.json), where a hidden sidebar can't stop it.
import { div } from "gpui-kit";
import {
  appHome,
  layout,
  nextCommand,
  notify,
  panes,
  readTextFile,
  run,
  shared,
  spaces,
  writeTextFile,
} from "herdr";
import { jump, jumpList, visit } from "./model.js";
import { addWorktree } from "./add.js";
import { focused, focusOn, newScratch, newThread } from "./threads.js";
import { nav, toPane } from "./nav.js";
import { SIDEBAR, findNode, toggleSidebar } from "./sidebar.js";

const GOING = 3000;
const SIDES = { left: "ctrl-h", down: "ctrl-j", up: "ctrl-k", right: "ctrl-l" };

export class Keys {
  constructor(cx, persist) {
    this.persist = persist;
    try {
      this.jumps = JSON.parse(localStorage.getItem("threads.jumps"));
    } catch {}
    this.jumps = jumpList(this.jumps);
    this.going = null; // { id, since }: a jump that hasn't landed yet
    if (persist)
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          try {
            this.press(command, cx);
          } catch (e) {
            console.error(`threads-side ${command}: ${e?.message ?? e}`);
          } // or no key would work again
          cx.notify();
        }
      });
  }

  press(command, cx) {
    const [what, side] = command.split("-"),
      here = spaces().find((s) => s.active);
    if (command === "focus")
      toPane(); // going down lands on this strip, which has nothing to do with the keyboard
    else if (what === "go" && globalThis.threadsOverlay) return;
    else if ((what === "go" || command === "zoom") && nav()?.busy)
      return; // the list takes it
    else if (command === "zoom") run("pane.zoom");
    else if (what === "go") this.go(side);
    else if (command === "fold") {
      if (nav()?.on) toPane();
      toggleSidebar();
    } else if (command === "scratch") newScratch(here?.machine ?? null, cx);
    else if (command === "new") newThread(here?.machine ?? null);
    else if (command === "add")
      addWorktree({
        machine: here?.machine ?? null,
        folder: here?.folder ?? "",
      });
    else if (command === "solo") this.solo(here);
    else if (what === "window") this.window(side, cx);
    else if (command === "back" || command === "forward")
      this.jump(command === "back" ? -1 : 1);
  }

  // nvim moves between its own splits and calls pane.go at its edge (nix-base, smart-splits).
  // Alone in its tab, a program gets the key: there is nowhere to go, and ctrl-l still clears. Left goes to the threads.
  go(side) {
    const all = panes(),
      on = all.find((p) => p.focused);
    const alone = on && all.filter((p) => p.tab === on.tab).length === 1;
    if (
      on?.terminal &&
      ((alone &&
        !(
          side === "left" && findNode(layout(), SIDEBAR.id)?.hidden !== true
        )) ||
        /^n?vim$/.test(on.program?.key ?? ""))
    )
      run("terminal.send_key", { keys: SIDES[side] });
    else run("pane.go", { direction: side });
  }

  // How see-through the window is: an option of the layout, and those are only set in settings.json.
  window(level, cx) {
    const file = `${appHome()}/settings.json`;
    const save = async () => {
      const text = await readTextFile(file),
        all = JSON.parse(text ?? "{}");
      all.layouts = {
        ...all.layouts,
        threads: { ...all.layouts?.threads, opacity: level },
      };
      await writeTextFile(file, JSON.stringify(all, null, 2), text);
    };
    cx.spawn(() =>
      save().catch((e) => {
        notify({
          title: "Couldn't change the window",
          body: String(e?.message ?? e),
          level: "error",
        });
      }),
    );
  }

  // Only the thread you're in, or all of them again.
  solo(here) {
    if (focused()) {
      focusOn(null);
      return;
    }
    const machine = here?.machine ?? null,
      last = shared("threads.last") ?? {};
    const key = Object.keys(last).find(
      (k) =>
        last[k] === here?.id && k.startsWith(`[${JSON.stringify(machine)},`),
    );
    if (key) focusOn(key);
  }

  jump(by) {
    const open = new Set(spaces().map((s) => s.id)),
      next = jump(this.jumps, by, (id) => open.has(id));
    if (!next) return;
    this.save(next);
    this.going = { id: next.list[next.at], since: Date.now() };
    run("space.select", { id: this.going.id });
  }

  save(jumps) {
    if (jumps === this.jumps) return;
    this.jumps = jumps;
    if (this.persist)
      localStorage.setItem("threads.jumps", JSON.stringify(jumps));
  }

  render() {
    const id = spaces().find((s) => s.active)?.id;
    if (
      this.going &&
      (this.going.id === id || Date.now() - this.going.since > GOING)
    )
      this.going = null;
    if (id && !this.going) this.save(visit(this.jumps, id));
    return div().size_full();
  }
}
