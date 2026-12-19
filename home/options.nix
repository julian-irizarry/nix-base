{ lib, pkgs, ... }:

{
  options.my = {
    gui.enable = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = ''
        Install the graphical pieces: COSMIC and Vicinae config, the
        sessionizer, the Herdr desktop app, kitty, wezterm, Nerd Fonts, VS Code
        and wl-clipboard. Turn off on headless machines; the shells, editor,
        tmux, herdr and CLI tools stay.
      '';
    };

    debugTools.enable = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Add system debugging and diagnostics tools: tracers and debuggers,
        process, disk and network inspection, hardware health and load
        generators. Linux only.
      '';
    };

    toolchains.enable = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Add compilers and build tools beyond the base set (which already has
        rustup, make, pkg-config, LLVM and the language servers): gcc, cmake,
        Go and Python.
      '';
    };

    nh.homeConfiguration = lib.mkOption {
      type = lib.types.str;
      default = pkgs.stdenv.hostPlatform.system;
      defaultText = lib.literalExpression "pkgs.stdenv.hostPlatform.system";
      example = "jirizarry-mac";
      description = ''
        homeConfigurations attribute the zsh `hms` helper passes to
        `nh home switch -c`. The default matches mkHome's per-system keys;
        set it when the consumer names its configuration differently.
        Ignored when home-manager runs inside NixOS, where `hms` uses
        `nh os switch`.
      '';
    };

    git = {
      userName = lib.mkOption {
        type = lib.types.str;
        description = "Git user.name.";
      };
      userEmail = lib.mkOption {
        type = lib.types.str;
        description = "Git user.email.";
      };
      signingKey = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Git signing key (SSH private key path for ssh format, or GPG key id). Null disables signing.";
      };
      signingFormat = lib.mkOption {
        type = lib.types.enum [
          "openpgp"
          "ssh"
          "x509"
        ];
        default = "ssh";
        description = "Git commit signing format. Default ssh matches Anduril's signing flow.";
      };
      extraIncludes = lib.mkOption {
        type = lib.types.listOf lib.types.attrs;
        default = [ ];
        description = ''
          List of conditional includes for ~/.gitconfig. Each entry is
          { condition = "gitdir:..."; contents = { ... }; }.
        '';
      };
    };

    nix = {
      extraNixPath = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        description = ''
          Additional entries appended to NIX_PATH. ~/.config/nix/nix.conf
          is owned by cachix/nix-installer; substituters and keys belong
          in /etc/nix/nix.custom.conf, not here.
        '';
      };
    };

    zsh.extraInitFragments = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = ''
        Shell fragments appended to the generated .zshrc. Used by the extended
        flake for secret wiring (op-based env vars) and work-only aliases.
      '';
    };

    ssh.onePassword.enable = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Write a 1Password SSH agent IdentityAgent snippet into
        ~/.ssh/config.d/identity-agent. The 1Password app must be running
        with SSH agent enabled for it to resolve.
      '';
    };

    ssh.extraHosts = lib.mkOption {
      type = lib.types.attrsOf lib.types.attrs;
      default = { };
      description = ''
        Additional ssh hosts keyed by host name, using programs.ssh
        matchBlock attribute names. Rendered to ~/.ssh/config.d/hm-hosts,
        not merged into programs.ssh (home-manager doesn't own ~/.ssh/config).
      '';
    };

    herdr = {
      worktreesDirectory = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        example = "~/sources/.worktrees";
        description = ''
          Where herdr creates worktrees (<directory>/<repo>/<branch>), written
          to `[worktrees] directory` in config.toml. Null leaves the key out
          and herdr uses its default.
        '';
      };
      newWorkspaceCwd = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        example = "~/sources";
        description = ''
          Directory new workspaces start in, written to
          `[terminal] new_workspace_cwd` in config.toml. Null leaves the key
          out so new workspaces follow the focused pane.
        '';
      };
      desktop.enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Install the Herdr desktop app (nixpkgs herdr-desktop): `herdr-app`
          plus a "Herdr" launcher entry on Linux and Herdr.app on macOS. It
          runs on herdr-core with its own settings, keys.json and mods; the
          herdr CLI, its config.toml and plugins are separate and unaffected.
        '';
      };
    };

    vicinae = {
      enableSessionizer = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Install the sessionizer vicinae extension. Disable to use vicinae
          without the extension.
        '';
      };
      codeRoots = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ "~/sources" ];
        description = ''
          Roots the sessionizer extension scans for project directories.
          Rendered to ~/.config/vicinae/sessionizer.json. Each entry is a
          path; leading ~ is expanded by the extension at runtime.
        '';
      };
      terminal = lib.mkOption {
        type = lib.types.enum [
          "wezterm"
          "kitty"
        ];
        default = "wezterm";
        description = ''
          Terminal backend the sessionizer extension targets. wezterm uses
          named workspaces; kitty uses tab titles.
        '';
      };
    };

    platform = {
      nixGL.enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Wrap GPU applications with nixGL for non-NixOS Linux. Set to false
          on NixOS where the system handles OpenGL natively.
        '';
      };
    };

    font = {
      nerdFamily = lib.mkOption {
        type = lib.types.str;
        default = "fira-code";
        description = ''
          Nerd Font family, matching the attribute name under
          pkgs.nerd-fonts (e.g. "fira-code", "jetbrains-mono", "hack").
        '';
      };
      name = lib.mkOption {
        type = lib.types.str;
        default = "FiraCode Nerd Font";
        description = ''
          Rendered font family name used by terminals and editors.
          Must match the font's actual family name after install.
        '';
      };
      size = lib.mkOption {
        type = lib.types.int;
        default = 13;
        description = "Default editor/terminal font size in points.";
      };
    };

    desktop = {
      hyprland = {
        enable = lib.mkOption {
          type = lib.types.bool;
          default = false;
          description = ''
            Enable the Hyprland home-manager config: keybinds, window rules,
            and the shell's start hook. Independent of sys.desktop.hyprland.enable on
            the NixOS side; enable both for a working compositor + user session.
          '';
        };

        shell = lib.mkOption {
          type = lib.types.enum [ "noctalia" ];
          default = "noctalia";
          description = ''
            Desktop shell launched on hyprland login. Enum currently fixed at
            "noctalia"; shaped for future alternatives.
          '';
        };

        plugins = lib.mkOption {
          type = lib.types.listOf lib.types.package;
          default = [ ];
          description = ''
            Hyprland plugin packages to enable. Packages come from
            pkgs.hyprlandPlugins (e.g. hy3, hyprbars).
          '';
        };

        idle = {
          enable = lib.mkOption {
            type = lib.types.bool;
            default = true;
            description = "Enable noctalia's idle behaviors for automatic screen locking and display power management.";
          };

          lockTimeout = lib.mkOption {
            type = lib.types.int;
            default = 300;
            description = "Seconds of inactivity before locking the screen.";
          };

          displayOffTimeout = lib.mkOption {
            type = lib.types.int;
            default = 600;
            description = "Seconds of inactivity before turning off the display.";
          };
        };
      };
    };
  };
}
