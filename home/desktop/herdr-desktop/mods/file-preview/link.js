// Cmd-click (Ctrl-click on Linux) on a markdown, HTML or image path in a
// terminal: a tab. mod.json's pattern picks the paths; main.js the kind.

import { run } from "herdr";

export async function handleLink(click) {
  const path = click.link.path;
  if (!path) return "pass";
  run("tab.new", { mod: "file-preview", props: { path } });
  return "handled";
}
