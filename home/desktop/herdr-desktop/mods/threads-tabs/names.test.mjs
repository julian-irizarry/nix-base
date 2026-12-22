import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("./names.js", import.meta.url), "utf8");
const { place, squeeze } = await import(
  `data:text/javascript,${encodeURIComponent(src)}`
);

test("place: parent and folder, or only the folder", () => {
  for (const [cwd, long, short] of [
    ["/home/me/sources/threads/thread-cli", "threads/thread-cli", "thread-cli"],
    ["/home/me/sources", "~/sources", "sources"],
    ["/home/me", "~", "~"],
    ["/home/me/", "~", "~"],
    ["/", "/", "/"],
    ["/tmp", "tmp", "tmp"],
    ["/root", "~", "~"],
    ["/rootless/x", "rootless/x", "x"],
    ["/home/me/My Files/a b", "My Files/a b", "a b"],
    ["/srv/日本語/café", "日本語/café", "café"],
    ["", null, null],
    [null, null, null],
  ])
    assert.deepEqual(
      [place(cwd), place(cwd, true)],
      [long, short],
      String(cwd),
    );
});

test("place: too long, the parent gives way before the folder", () => {
  assert.equal(
    place("/w/upgrade-to-postgres-18/nix-homelab"),
    "upgrade-to-p…/nix-homelab",
  );
  assert.equal(
    place("/w/homelab/nix-homelab-opnsense-vlan"),
    "nix-homelab-opnsense-vlan",
  );
  assert.equal(
    place("/w/x/nix-homelab-opnsense-firewall-rules-2"),
    "nix-homelab-…wall-rules-2",
  );
  assert.equal(place("/w/x/" + "🦀".repeat(60)).includes("\uFFFD"), false);
});

test("place: same folder name in two places shows the parent", () => {
  assert.equal(place("/w/api/src", true, ["/w/web/src"]), "api/src");
  assert.equal(
    place("/w/api/src", true, ["/w/api/src", null, "/w/web"]),
    "src",
  );
  const a = "/w/checkout-service-api/packages-shared-components-library",
    b = a.replace("api", "web");
  assert.notEqual(place(a, true, [b]), place(b, true, [a]));
});

test("place: never longer than a tab", () => {
  for (let p = 0; p < 60; p++)
    for (let f = 1; f < 60; f++)
      for (const short of [true, false])
        for (const others of [[], [`/z/${"f".repeat(f)}`]])
          assert.ok(
            [...place(`/${"p".repeat(p)}/${"f".repeat(f)}`, short, others)]
              .length <= 25,
            `${p} ${f}`,
          );
  assert.equal(squeeze("abcdef", 5), "ab…ef");
});
