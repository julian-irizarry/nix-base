# nix-base

Cross-platform **NixOS + home-manager** library flake. Exposes reusable module
sets and helpers for a private consumer flake to import.

This repo is a **library** — it is not directly activatable. A consumer flake
supplies identity, hardware config, and calls `mkSystem` or `mkHome`.

## Usage

### NixOS with integrated home-manager

```nix
{
  inputs.nix-base.url = "github:<user>/nix-base";

  outputs = { nix-base, ... }: {
    nixosConfigurations.workstation = nix-base.lib.mkSystem {
      system = "x86_64-linux";
      modules = [
        ./hardware-configuration.nix
        {
          sys.hostname = "workstation";
          sys.username = "you";
          sys.nvidia.enable = true;
          sys.nvidia.prime.enable = true;
          sys.nvidia.prime.intelBusId = "PCI:0:2:0";
          sys.nvidia.prime.nvidiaBusId = "PCI:1:0:0";
          sys.docker.enable = true;
          sys.bluetooth.enable = true;
          sys.swap.size = 32768;
          sys.swap.enableHibernate = true;
        }
      ];
      homeModules = [
        {
          my.git.userName = "Your Name";
          my.git.userEmail = "you@work.com";
          my.git.signingKey = "~/.ssh/id_ed25519.pub";
        }
        {
          # Work-specific packages and shell config
          home.packages = with pkgs; [ slack awscli2 kubectl ];
          my.zsh.extraInitFragments = [
            ''
              if command -v op >/dev/null 2>&1; then
                export SECRET="$(op read 'op://vault/item/field' 2>/dev/null)"
              fi
            ''
          ];
          my.ssh.extraHosts = {
            dev-server = {
              hostname = "10.0.0.1";
              user = "deploy";
            };
          };
        }
      ];
    };
  };
}
```

Activate: `sudo nixos-rebuild switch --flake .#workstation`

### Standalone home-manager (non-NixOS)

```nix
{
  inputs.nix-base.url = "github:<user>/nix-base";

  outputs = { nix-base, ... }: {
    homeConfigurations = nix-base.lib.mkHome {
      modules = [{
        home.username = "you";
        my.git.userName = "Your Name";
        my.git.userEmail = "you@example.com";
      }];
    };
  };
}
```

Activate: `home-manager switch --flake .#x86_64-linux` or `.#aarch64-darwin`

Set `programs.nh.flake` to your consumer checkout and the `hms` helper (fish
and zsh) prefills `nh home switch` for the current system from any directory.

kitty, wezterm, and herdr start fish. The login shell stays zsh, which also
remains configured for SSH sessions, scripts, and Claude Code's Bash tool.

### Without the helpers

`homeModules.default` and `nixosModules.default` are self-contained (they bring
their own third-party modules), so they can be imported into a
`homeManagerConfiguration` or `nixosSystem` you build yourself. `mkHome` /
`mkSystem` add only `allowUnfree`, the `inputs` special arg, and the
home-manager-in-NixOS wiring.

## NixOS options (`sys.*`)

| Option                           | Type        | Default              | Description                                            |
| -------------------------------- | ----------- | -------------------- | ------------------------------------------------------ |
| `sys.role`                       | enum        | `"workstation"`      | `"server"`: no desktop, audio, GUI apps or libvirt     |
| `sys.hostname`                   | str         | —                    | `networking.hostName`                                  |
| `sys.username`                   | str         | —                    | Primary user (groups: wheel, networkmanager, libvirtd) |
| `sys.timezone`                   | str         | `"America/New_York"` | `time.timeZone`                                        |
| `sys.locale`                     | str         | `"en_US.UTF-8"`      | `i18n.defaultLocale`                                   |
| `sys.nvidia.enable`              | bool        | `false`              | Proprietary NVIDIA drivers                             |
| `sys.nvidia.prime.enable`        | bool        | `false`              | Hybrid Intel+NVIDIA offload                            |
| `sys.nvidia.prime.intelBusId`    | str         | `""`                 | Intel GPU PCI bus ID                                   |
| `sys.nvidia.prime.nvidiaBusId`   | str         | `""`                 | NVIDIA GPU PCI bus ID                                  |
| `sys.docker.enable`              | bool        | `false`              | Docker + user group                                    |
| `sys.bluetooth.enable`           | bool        | `false`              | Bluez                                                  |
| `sys.printing.enable`            | bool        | `false`              | CUPS                                                   |
| `sys.fingerprint.enable`         | bool        | `false`              | fprintd                                                |
| `sys.thunderbolt.enable`         | bool        | `false`              | bolt (TB4 authorization)                               |
| `sys.autoLogin`                  | bool        | `false`              | Skip greeter (use with FDE)                            |
| `sys.swap.size`                  | int or null | `null`               | Swap file size in MB                                   |
| `sys.swap.enableHibernate`       | bool        | `false`              | Suspend-to-disk                                        |
| `sys.nix.extraSubstituters`      | list        | `[]`                 | Binary cache URLs                                      |
| `sys.nix.extraTrustedPublicKeys` | list        | `[]`                 | Cache public keys                                      |
| `sys.nix.trustedUsers`           | list str    | `[]`                 | Added to nix.settings.trusted-users                    |
| `sys.nix.extraSettings`          | attrs       | `{}`                 | Free-form merge into nix.settings                      |
| `sys.nix.netrcFile`              | nullOr str  | `null`               | Path to externally-managed netrc                       |
| `sys.nix.distributedBuilds`      | bool        | `false`              | Enable remote builders                                 |
| `sys.determinate.enable`         | bool        | `false`              | Use Determinate Nix instead of upstream nix            |
| `sys.boot.loader`                | enum        | `"systemd-boot"`     | Bootloader; "grub" enables cryptodisk                  |
| `sys.boot.fido2Unlock.enable`    | bool        | `false`              | YubiKey LUKS auto-unlock in initrd                     |
| `sys.desktop.cosmic.enable`      | bool        | role is workstation  | COSMIC desktop + greeter                               |
| `sys.desktop.hyprland.enable`    | bool        | `false`              | Hyprland compositor + portal (+ noctalia cachix)       |

**Hardcoded** (always enabled): fwupd, firewall, polkit, flakes, zsh. On
workstations (the default `sys.role`) also PipeWire, NetworkManager, 1Password,
Chromium, Obsidian and libvirt; servers get systemd-networkd instead. COSMIC is on
by default but now gated via `sys.desktop.cosmic.enable`; hyprland may be
enabled alongside it and the greeter lists both sessions.

### Hyprland + noctalia service deps

Noctalia's panels surface data from services nix-base does not auto-enable
when `sys.desktop.hyprland.enable = true`. Add these to your consumer flake
(typically laptop configs) for full widget coverage:

| Service                                 | Enables                                |
| --------------------------------------- | -------------------------------------- |
| `networking.networkmanager.enable`      | wifi (already hardcoded)               |
| `hardware.bluetooth.enable`             | bluetooth (via `sys.bluetooth.enable`) |
| `services.power-profiles-daemon.enable` | power profile toggle                   |
| `services.upower.enable`                | battery widget                         |

Missing deps don't break noctalia — the affected widgets just show no data.

## Home-manager options (`my.*`)

| Option                        | Type        | Default                | Description                                                  |
| ----------------------------- | ----------- | ---------------------- | ------------------------------------------------------------ |
| `my.gui.enable`               | bool        | `true`                 | Graphical apps, terminals and fonts; off for headless hosts  |
| `my.debugTools.enable`        | bool        | `false`                | Tracers, debuggers, disk/network/hardware tools (Linux)      |
| `my.toolchains.enable`        | bool        | `false`                | gcc, cmake, Go and Python on top of the base toolchain       |
| `my.git.userName`             | str         | —                      | Git user.name                                                |
| `my.git.userEmail`            | str         | —                      | Git user.email                                               |
| `my.git.signingKey`           | str or null | `null`                 | SSH/GPG signing key                                          |
| `my.git.signingFormat`        | enum        | `"ssh"`                | openpgp, ssh, x509                                           |
| `my.git.extraIncludes`        | list        | `[]`                   | Conditional gitconfig includes                               |
| `my.zsh.extraInitFragments`   | list        | `[]`                   | Shell snippets appended to .zshrc (zsh only, not fish)       |
| `my.nh.homeConfiguration`     | str         | current system         | homeConfigurations name `hms` switches                       |
| `my.ssh.extraHosts`           | attrs       | `{}`                   | SSH matchBlocks                                              |
| `my.font.nerdFamily`          | str         | `"fira-code"`          | Nerd font attr name                                          |
| `my.font.name`                | str         | `"FiraCode Nerd Font"` | Font family for terminals/editors                            |
| `my.font.size`                | int         | `13`                   | Font size                                                    |
| `my.herdr.worktreesDirectory` | str or null | `null`                 | herdr `[worktrees] directory`; unset keeps the default       |
| `my.herdr.newWorkspaceCwd`    | str or null | `null`                 | herdr `[terminal] new_workspace_cwd`; unset follows the pane |
| `my.herdr.desktop.enable`     | bool        | `true`                 | Herdr desktop app (`herdr-desktop`), Linux and Apple Silicon |
| `my.platform.nixGL.enable`    | bool        | `true`                 | GPU wrapping (auto-disabled on NixOS)                        |
| `my.desktop.hyprland.enable`  | bool        | `false`                | Hyprland home config (keybinds, window rules, shell)         |
| `my.desktop.hyprland.shell`   | enum        | `"noctalia"`           | Shell launched on hyprland login                             |

### Headless machines

Servers built with `mkSystem` and `sys.role = "server"` can still take
`homeModules`. Set `my.gui.enable = false` to keep the shells, prompt, neovim,
tmux, herdr and CLI tools while leaving out COSMIC and Vicinae config, the
sessionizer, the Herdr app, kitty, wezterm, Nerd Fonts, VS Code and
wl-clipboard. `my.debugTools.enable` and `my.toolchains.enable` add the
diagnostics and compilers useful on a box you SSH into.

### Sessionizer and the Herdr app

The sessionizer is Linux-only: it ships as a vicinae extension built in the nix
sandbox and dropped into `~/.local/share/vicinae/extensions/`. The Herdr
desktop app (`my.herdr.desktop.enable`, on by default) installs `Herdr.app` on
macOS, which Raycast lists, and a "Herdr" launcher entry on Linux.

It also links a layout for Herdr, read-only: pick **Threads** under
Settings > Look. The sidebar groups spaces by thread (see `thread --help`), on
this computer and any other added to Herdr. Its options are in the same
settings screen. Shortcuts are in `home/desktop/herdr-desktop/keys.json`, plus
the macOS `cmd` keys (quit, hide, copy, paste) in `keys.macos.json`:

| Keys                           | What they do                                      |
| ------------------------------ | ------------------------------------------------- |
| `ctrl+shift+g`                 | Find any thread, space, tab or agent              |
| `ctrl+f`, `ctrl+g` in there    | List only threads, or everything                  |
| `ctrl+shift+n`, `ctrl+shift+a` | New thread, add a worktree to this one            |
| `ctrl+alt+n`                   | New space outside threads                         |
| `ctrl+h/j/k/l`                 | Move between panes, Neovim splits and the sidebar |
| `a` in the sidebar             | Add a worktree to the thread, or a space          |
| `ctrl+shift+f`                 | Zoom a pane; in the sidebar, show only one thread |
| `ctrl+shift+s`                 | Fold the sidebar                                  |
| `ctrl+shift+o`, `ctrl+shift+i` | Back and forward through spaces                   |
| `ctrl+F10`, `F11`, `F12`       | Window solid, 85% or 55%                          |

The first switch moves files you already have there aside, as `*.hm-bak`.

## Development

```bash
# Format
nix fmt

# Run all checks (evaluation + formatting + VM test)
nix flake check --show-trace

# Run individual checks
nix build .#checks.x86_64-linux.home        # home-manager smoke build
nix build .#checks.x86_64-linux.nixos        # NixOS evaluation smoke build
nix build .#checks.x86_64-linux.nixos-vm     # NixOS VM integration test
nix build .#checks.x86_64-linux.formatting   # treefmt check
```

## Structure

```
nix-base/
├── flake.nix
├── lib/
│   ├── mkHome.nix         # homeManagerConfiguration wrapper
│   └── mkSystem.nix       # nixosSystem wrapper + optional home-manager
├── home/                  # home-manager modules
│   ├── options.nix        # my.* options
│   ├── cli/  desktop/  editors/  identity/
│   ├── network/  nix/  platform/  shell/  terminal/
│   └── ...
├── nixos/                 # NixOS modules
│   ├── options.nix        # sys.* options
│   ├── boot/  desktop/  hardware/  networking/
│   ├── nix/  programs/  security/  services/
│   ├── users/  virtualisation/
│   ├── installer/         # ISO installer image (disko + install-image wrapper)
│   └── tests/             # VM integration tests
└── darwin/                # future nix-darwin
```
