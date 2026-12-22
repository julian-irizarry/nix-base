# herdr-open [--split | --dialog] <file>: preview a markdown, HTML or image
# file in Herdr Desktop. By default in a new tab; --split in a vsplit beside
# the focused pane; --dialog in a dialog over the window.
usage="usage: herdr-open [--split | --dialog] <file.md|.html|.png|...>"
how='tab'
case "${1:-}" in
--split)
  how='split'
  shift
  ;;
--dialog)
  how='dialog'
  shift
  ;;
-h | --help)
  echo "$usage"
  exit 0
  ;;
esac
[ $# -eq 1 ] || { echo "$usage" >&2; exit 2; }
[ -f "$1" ] || { echo "herdr-open: $1 is not a file" >&2; exit 1; }

path=$(realpath -- "$1")
name=$(basename -- "$path")
# The same extensions as the file-preview mod's KINDS, which picks the kind.
case "${name,,}" in
*.md | *.markdown | *.mdx | *.html | *.htm) ;;
*.png | *.jpg | *.jpeg | *.gif | *.webp | *.bmp | *.ico | *.svg) ;;
*)
  echo "herdr-open: can't preview $name" >&2
  exit 1
  ;;
esac
props=$(jq -n --arg path "$path" '{path: $path}')

# A mod pane isn't told its own id: name it from the reply. The tab stays
# unnamed, as the Threads sidebar gives a named tab a line of its own.
name_pane() {
  local pane
  pane=$(jq -r '.pane // empty' <<<"$1")
  [ -n "$pane" ] || return 0
  herdr-app "do" pane.rename "$(jq -n --arg pane "$pane" --arg name "$name" '{pane: $pane, name: $name}')" >/dev/null
}

# Waits up to 5 s for a test to fail; false if it never does.
wait_until_not() {
  for _ in $(seq 50); do
    "$@" || return 0
    sleep 0.1
  done
  return 1
}
launcher_open() {
  herdr-app status | jq -e '.overlays | index("file-preview-dialog")' >/dev/null
}

case "$how" in
tab)
  reply=$(herdr-app "do" tab.new "$(jq -n --argjson props "$props" '{mod: "file-preview", props: $props}')")
  name_pane "$reply"
  ;;
split)
  reply=$(herdr-app "do" pane.split "$(jq -n --argjson props "$props" '{direction: "right", mod: "file-preview", props: $props}')")
  name_pane "$reply"
  ;;
dialog)
  # mod.open takes no props: the launcher reads the request from this file
  # and removes it. mod.open also toggles: one request at a time, and only
  # while no launcher is open.
  dir=${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/data/file-preview
  request=$dir/request.json
  mkdir -p "$dir"
  wait_until_not test -e "$request" || rm -f "$request"
  wait_until_not launcher_open || { echo "herdr-open: the dialog launcher is still open" >&2; exit 1; }
  printf '%s\n' "$props" >"$request"
  herdr-app "do" mod.open --name file-preview-dialog >/dev/null
  wait_until_not test -e "$request" || {
    rm -f "$request"
    echo "herdr-open: the dialog didn't open" >&2
    exit 1
  }
  ;;
esac
