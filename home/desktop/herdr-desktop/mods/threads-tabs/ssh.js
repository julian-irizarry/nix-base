// Same as in threads-side/model.js, which has its tests.
export function sshHost(argv) {
  if (!/(^|\/)ssh$/.test(argv?.[0] ?? "")) return null; // still the shell that starts it
  const rest = argv.slice(1);
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("-")) {
      const url = rest[i].startsWith("ssh://"),
        host = rest[i].replace(/^ssh:\/\//, "").replace(/^.*@/, "");
      return (
        (url ? host.replace(/\/.*$/, "").replace(/:\d+$/, "") : host).replace(
          /^\[(.*)\]$/,
          "$1",
        ) || null
      ); // only a URL has a port
    }
    if (/^-[A-Za-z]*[BbcDEeFIiJLlmOoPpQRSWw]$/.test(rest[i])) i++; // its value is the next word
  }
  return null;
}

// Where each terminal's ssh went: asked again now and then, since the next ssh in it may go elsewhere.
export class Hosts {
  constructor() {
    this.of = {};
    this.asked = {};
  }

  // Terminals to ask about, of those running ssh now. The first asks may still see the shell that starts it.
  due(ssh, now) {
    for (const id of Object.keys(this.asked))
      if (!ssh.includes(id)) {
        delete this.asked[id];
        delete this.of[id];
      }
    return ssh.filter((id) => {
      const a = this.asked[id];
      return !a || now - a.at >= (this.of[id] || a.times > 5 ? 30000 : 2000);
    });
  }

  // True when it changed.
  got(id, argv, now) {
    this.asked[id] = { at: now, times: (this.asked[id]?.times ?? 0) + 1 };
    const host = sshHost(argv) ?? this.of[id] ?? null,
      changed = host !== (this.of[id] ?? null);
    this.of[id] = host;
    return changed;
  }
}
