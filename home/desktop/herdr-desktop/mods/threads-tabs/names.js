// What a tab is called when it goes by its folder.
const MOST = 25; // about what fits a tab
const HOME = /^(\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/;

// The middle goes first: worktrees often differ only at the end.
export function squeeze(text, most) {
  const all = [...text];
  if (all.length <= most) return text;
  const end = Math.floor((most - 1) / 2);
  return `${all.slice(0, most - 1 - end).join("")}…${all.slice(all.length - end).join("")}`;
}

const split = (cwd) => cwd.replace(HOME, "~").split("/").filter(Boolean);

// parent/folder, or only the folder when `short`, unless one of `others` (paths) has a folder of the same name.
// The folder matters most, so the parent gives way first.
export function place(cwd, short = false, others = []) {
  if (!cwd) return null;
  const parts = split(cwd),
    folder = parts.at(-1),
    parent = parts.at(-2);
  if (!folder) return "/";
  const twin = others.some((o) => {
    const p = o ? split(o) : [];
    return p.at(-1) === folder && p.join("/") !== parts.join("/");
  });
  if (!parent || (short && !twin)) return squeeze(folder, MOST);
  const left = MOST - 1 - [...folder].length;
  if ([...parent].length <= left) return `${parent}/${folder}`;
  if (left >= 4) return `${[...parent].slice(0, left - 1).join("")}…/${folder}`;
  return twin
    ? `${squeeze(parent, 9)}/${squeeze(folder, MOST - 10)}`
    : squeeze(folder, MOST);
}
