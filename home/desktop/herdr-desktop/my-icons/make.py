#!/usr/bin/env python3
"""Color copies of Herdr's one-color program icons, listed in ../programs.json. Reads colors.json here.

Run it from anywhere, on a computer where Herdr has started once: its icons come from ~/.config/herdr-app/icons.
"""
import colorsys, hashlib, json, pathlib, re

here = pathlib.Path(__file__).parent
stock = pathlib.Path.home() / ".config/herdr-app/icons"
DARK, WANT = "#17181a", 4.0  # the background, and the least contrast against it


def rgb(h): return [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]


def light(h):
    r, g, b = [c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in rgb(h)]
    return .2126 * r + .7152 * g + .0722 * b + .05


def readable(h):
    hue, l, s = colorsys.rgb_to_hls(*rgb(h))
    while light(h) / light(DARK) < WANT and l < .95:
        l += .01
        h = "#" + "".join(f"{round(c * 255):02x}" for c in colorsys.hls_to_rgb(hue, l, s))
    return h


table = json.loads((here.parent / "programs.json").read_text())
for key, color in json.loads((here / "colors.json").read_text()).items():
    mine = here / "src" / f"{key.lower()}.svg"  # drawn here instead of Herdr's
    svg = (mine if mine.exists() else stock / f"{key.lower()}.svg").read_text()
    if color != "text":  # "text": the tab's own text color
        color = readable(color)
        svg = svg.replace("currentColor", color) if "currentColor" in svg else svg.replace("<svg", f'<svg fill="{color}"', 1)
    # Herdr keeps an icon by its name, so a changed one needs a new name.
    name = f"{key.lower()}-{hashlib.sha1(svg.encode()).hexdigest()[:6]}.svg"
    (here / name).write_text(svg)
    table["programs"][key] = {"icon": f"my-icons/{name}", "tint": color == "text"}
(here.parent / "programs.json").write_text(json.dumps(table, indent=2) + "\n")
used = {pathlib.Path(p["icon"]).name for p in table["programs"].values() if "icon" in p}
for old in here.glob("*-??????.svg"):
    if old.name not in used:
        old.unlink()
