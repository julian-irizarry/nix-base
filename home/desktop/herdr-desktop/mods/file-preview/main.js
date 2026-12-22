// Read-only preview of one file, with props {path}; the extension picks the
// kind. Opened by `herdr-open` (herdr-open.sh: tab.new, pane.split or a
// dialog) and by Cmd-click (Ctrl-click on Linux) on a path (link.js: tab.new).
// markdown, html: the text, read again every 1.5 s. Standalone local images
// in markdown (a line that is only `![alt](path)`, outside code fences) are
// drawn from a copy under the app home, since image() reads only there. An
// image is copied once per session: a changed one shows after a restart.
// image: drawn from the same kind of copy.
// Key: backspace goes back after a link opened another file here. The tab's
// ×, the pane's own close and a dialog's Esc close it; this mod closes nothing.

import * as fs from "fs/promises";
import { View, div, image } from "gpui-kit";
import { v_flex, TextView } from "gpui-base";
import {
  appHome,
  exec,
  panes,
  props,
  readTextFile,
  run,
  spaces,
  theme,
  window,
} from "herdr";

const RELOAD_MS = 1500;
// An image in markdown is drawn at its own size, at most this wide (px).
const IMAGE_MAX_WIDTH = 900;
const CACHE = "data/file-preview";
const KINDS = {
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  html: "html",
  htm: "html",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  ico: "image",
  svg: "image",
};
const IMAGE_LINE =
  /^\s*!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
// A link reference definition (not a footnote's): each text segment is its
// own document, so each gets them all.
const DEFINITION = /^\s{0,3}\[(?!\^)[^\]]+\]:\s*\S/;

const extOf = (path) => /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
const kindOf = (path) => KINDS[extOf(path)] ?? null;
const baseOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const dirOf = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const isLocal = (ref) =>
  !/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith("//");
// A link target as a file path: no ?query or #fragment, %XX decoded (a
// stray % stays as it is).
function pathOf(ref) {
  const plain = ref.split(/[?#]/)[0];
  try {
    return decodeURIComponent(plain);
  } catch {
    return plain;
  }
}
// A file Herdr can't preview, or a mailto: link: the system's opener.
function openOutside(target) {
  const opener = window()?.platform === "macos" ? "open" : "xdg-open";
  exec(opener, [target]).catch(() => {});
}

// `ref` against the folder `dir`, with . and .. resolved.
function resolve(dir, ref) {
  const out = [];
  for (const part of `${ref.startsWith("/") ? "" : `${dir}/`}${ref}`.split(
    "/",
  )) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return `/${out.join("/")}`;
}

function hashOf(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++)
    h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

// The copies already made this session: source path → path under the app home.
const copies = new Map();

async function copyIn(path) {
  if (copies.has(path)) return copies.get(path);
  const rel = `${CACHE}/${hashOf(path)}-${baseOf(path)}`;
  await exec("mkdir", ["-p", `${appHome()}/${CACHE}`]);
  const done = await exec("cp", ["-f", path, `${appHome()}/${rel}`]);
  if (done.code !== 0) throw new Error(`can't read ${path}`);
  copies.set(path, rel);
  return rel;
}

// {w, h} of a PNG, JPEG, GIF or WebP from its first bytes; null for the rest
// (an SVG) or a file that doesn't read.
async function sizeOf(rel) {
  try {
    const b = new Uint8Array(await fs.readFile(`${appHome()}/${rel}`));
    const be16 = (i) => (b[i] << 8) | b[i + 1];
    const le16 = (i) => b[i] | (b[i + 1] << 8);
    const le24 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
    const tag = (i, text) =>
      [...text].every((c, k) => b[i + k] === c.charCodeAt(0));
    if (b[0] === 0x89 && tag(1, "PNG"))
      return { w: (be16(16) << 16) | be16(18), h: (be16(20) << 16) | be16(22) };
    if (tag(0, "GIF8")) return { w: le16(6), h: le16(8) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      for (let i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) i++;
        else if (
          b[i + 1] >= 0xc0 &&
          b[i + 1] <= 0xcf &&
          ![0xc4, 0xc8, 0xcc].includes(b[i + 1])
        )
          return { w: be16(i + 7), h: be16(i + 5) };
        else i += 2 + be16(i + 2);
      }
      return null;
    }
    if (tag(0, "RIFF") && tag(8, "WEBP")) {
      if (tag(12, "VP8X")) return { w: 1 + le24(24), h: 1 + le24(27) };
      if (tag(12, "VP8L"))
        return {
          w: 1 + (b[21] | ((b[22] & 0x3f) << 8)),
          h: 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10)),
        };
      if (tag(12, "VP8 "))
        return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
    }
  } catch {
    // unreadable: drawn by width alone
  }
  return null;
}

// The local image path of a standalone image line, or null.
function imageAt(line, dir) {
  const m = IMAGE_LINE.exec(line);
  const ref = m && (m[2] ?? m[3]);
  if (!ref || !isLocal(ref)) return null;
  const path = pathOf(ref);
  return kindOf(path) === "image" ? resolve(dir, path) : null;
}

// Markdown → [{text} | {src, size}] in order: a standalone local image is its
// own entry, everything between is text for the markdown view.
async function segmentsOf(text, dir) {
  const all = text.split("\n");
  const out = [];
  let lines = [];
  let fence = null;
  const flush = () => {
    if (lines.length) out.push({ text: lines.join("\n") });
    lines = [];
  };
  for (const line of all) {
    const marker = FENCE.exec(line)?.[1];
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length)
        fence = null;
    } else if (marker) fence = marker;
    const path = fence || marker ? null : imageAt(line, dir);
    let src = null;
    if (path) {
      try {
        src = await copyIn(path);
      } catch {
        src = null; // missing: the line stays markdown text
      }
    }
    if (src) {
      flush();
      out.push({ src, size: await sizeOf(src) });
    } else lines.push(line);
  }
  flush();
  const definitions = all.filter((line) => DEFINITION.test(line));
  if (definitions.length && out.length > 1)
    for (const s of out) if (s.text) s.text += `\n\n${definitions.join("\n")}`;
  return out;
}

export default class FilePreview extends View {
  init(_props, cx) {
    this.p = props() ?? {};
    this.handle = cx.focus_handle();
    this.history = [];
    this.doc = {
      path: this.p.path,
      kind: kindOf(this.p.path ?? ""),
      src: null,
    };
    this.text = null;
    this.segments = null;
    this.error = null;
    this.load(cx);
    cx.timer.every(
      RELOAD_MS,
      (cx) => this.doc.kind !== "image" && this.load(cx),
    );
    this.grabKeys(cx);
    if (!this.p.overlay) this.findPane(cx);
  }

  // The pane, not the tab, carries the file name: the Threads sidebar gives
  // a named tab a line of its own. The tab bar shows a mod tab's pane name.
  // A mod pane isn't told its id, so herdr-open names the pane from the reply
  // to tab.new or pane.split. For link.js's tab.new (no reply in a mod), this
  // copy names the shown tab's unnamed file-preview pane, only if it is the
  // one such pane. The name stays the opened file's.
  findPane(cx) {
    cx.spawn(async (cx) => {
      for (let i = 0; i < 20; i++) {
        const shown = spaces()
          .find((s) => s.active)
          ?.tabs.find((t) => t.active)?.id;
        const unnamed = panes().filter(
          (p) => p.mod === "file-preview" && !p.name && p.tab === shown,
        );
        if (unnamed.length === 1)
          return run("pane.rename", {
            pane: unnamed[0].pane,
            name: baseOf(this.doc.path),
          });
        if (unnamed.length > 1) return;
        await cx.sleep(100);
      }
    });
  }

  // The keyboard, once the view is drawn (a new pane may take a moment).
  grabKeys(cx) {
    cx.spawn(async (cx) => {
      for (let i = 0; i < 10; i++) {
        try {
          this.handle.focus();
        } catch {
          // not drawn yet
        }
        await cx.sleep(100);
        if (this.handle.is_focused()) return;
      }
    });
  }

  load(cx) {
    const doc = this.doc;
    cx.spawn(async (cx) => {
      let text = null;
      let segments = null;
      let src = doc.src;
      let error = null;
      try {
        if (!doc.kind) {
          error = `can't preview ${doc.path}`;
        } else if (doc.kind === "image") {
          src = src ?? (await copyIn(doc.path));
        } else {
          text = await readTextFile(doc.path);
          if (text === null) error = `${doc.path} is not there`;
          else if (text === this.text && this.doc === doc)
            return; // unchanged
          else if (doc.kind === "markdown")
            segments = await segmentsOf(text, dirOf(doc.path));
        }
      } catch (e) {
        error = String(e?.message ?? e);
      }
      if (this.doc !== doc) return; // another file opened meanwhile
      const same =
        text === this.text && src === this.doc.src && error === this.error;
      if (same) return;
      this.text = text;
      this.segments = segments;
      this.doc.src = src;
      this.error = error;
      cx.notify();
    });
  }

  open(path, cx) {
    const kind = kindOf(path);
    if (!kind) return openOutside(path);
    this.history.push(this.doc);
    this.show({ path, kind, src: null }, cx);
  }

  back(cx) {
    const doc = this.history.pop();
    if (doc) this.show(doc, cx);
  }

  show(doc, cx) {
    this.doc = doc;
    this.text = null;
    this.segments = null;
    this.error = null;
    this.load(cx);
    // A link click stops its press before the root's on_mouse_down, and the
    // view that had the keys goes with the old document: take them again.
    this.grabKeys(cx);
    cx.notify();
  }

  // A clicked link's target as written: the web goes to the browser (cx.open_url
  // takes only absolute http(s) URLs), a file Herdr can preview opens here,
  // any other file or a mailto: to the system.
  link(url, cx) {
    if (/^https?:\/\//i.test(url)) return cx.open_url(url);
    if (/^mailto:/i.test(url)) return openOutside(url);
    if (!isLocal(url) && !/^file:/i.test(url)) return;
    const ref = pathOf(url.replace(/^file:\/\//i, ""));
    if (!ref) return;
    this.open(resolve(dirOf(this.doc.path), ref), cx);
  }

  key(e, cx) {
    if (e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt)
      return false;
    if (e.key === "backspace") this.back(cx);
    else return false;
    return true;
  }

  // An image of a markdown file: its own size, at most IMAGE_MAX_WIDTH wide.
  // Without a size (an SVG), the width alone.
  picture({ src, size }) {
    if (!size?.w || !size?.h)
      return div()
        .flex_none()
        .w_full()
        .max_w(IMAGE_MAX_WIDTH)
        .child(image(src).w_full());
    const w = Math.min(size.w, IMAGE_MAX_WIDTH);
    return div()
      .flex_none()
      .w(w)
      .h(Math.round((w * size.h) / size.w))
      .child(image(src).size_full());
  }

  body(t) {
    const doc = this.doc;
    if (this.error) return div().text_color(t.dim).child(this.error);
    if (doc.kind === "image")
      return doc.src
        ? div().flex_1().min_h(0).w_full().child(image(doc.src).size_full())
        : div().text_color(t.dim).child("Loading");
    if (this.text === null) return div().text_color(t.dim).child("Loading");
    const view = (id, text) => {
      const v =
        doc.kind === "html"
          ? TextView.html(id, text)
          : TextView.markdown(id, text);
      return v.selectable(true).on_link_click((url, cx) => this.link(url, cx));
    };
    const pictures = this.segments?.some((s) => s.src);
    if (!pictures)
      return view("file-preview-text", this.text)
        .scrollable(true)
        .flex_1()
        .min_h(0);
    return v_flex()
      .id("file-preview-scroll")
      .flex_1()
      .min_h(0)
      .gap(10)
      .overflow_y_scrollbar()
      .children(
        this.segments.map((s, i) =>
          s.src
            ? this.picture(s)
            : view(`file-preview-text-${i}`, s.text).flex_none(),
        ),
      );
  }

  render() {
    const t = theme();
    return v_flex()
      .id("file-preview")
      .size_full()
      .px(18)
      .py(12)
      .text_size(13)
      .text_color(t.foreground)
      .track_focus(this.handle)
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => {
        if (!this.key(e, cx)) return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(this.body(t));
  }
}
