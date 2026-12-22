// `herdr-open --dialog`: takes the request herdr-open wrote, removes it, and
// opens file-preview as a dialog, then closes its own 2 px window.
// mod.open toggles: herdr-open waits until this window is gone before the
// next request, so a quick second call doesn't close it instead.

import { View, div } from "gpui-kit";
import {
  appHome,
  closeOverlay,
  exec,
  notify,
  openOverlay,
  props,
  readTextFile,
} from "herdr";

export default class FilePreviewDialog extends View {
  init(_props, cx) {
    const me = props()?.overlay;
    const file = `${appHome()}/data/file-preview/request.json`;
    cx.spawn(async () => {
      try {
        const request = JSON.parse(await readTextFile(file));
        await exec("rm", ["-f", file]);
        openOverlay({
          mod: "file-preview",
          props: request,
          kind: "dialog",
          width: 0.9,
          height: 0.9,
        });
      } catch (e) {
        notify({
          title: "file-preview",
          body: String(e?.message ?? e),
          level: "error",
        });
      }
      if (me) closeOverlay(me);
    });
  }

  render() {
    return div();
  }
}
