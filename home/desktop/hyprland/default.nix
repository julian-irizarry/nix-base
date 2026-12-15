{
  config,
  lib,
  pkgs,
  osConfig ? null,
  ...
}:

let
  cfg = config.my.desktop.hyprland;
  kb = import ./keybinds.nix { inherit lib; };
  # Comes from nixpkgs, which bumps it together with hyprland: plugins are
  # ABI-locked to the compositor they were built against.
  allPlugins = [ pkgs.hyprlandPlugins.hyprspace ] ++ cfg.plugins;

  windowRule =
    name: class: props:
    {
      inherit name;
      match.class = class;
    }
    // props;

  borderGradient = {
    colors = [
      "rgba(F0B6D0ee)"
      "rgba(8BD5CAee)"
    ];
    angle = 45;
  };
in
{
  imports = [ ./noctalia.nix ];

  config = lib.mkIf (cfg.enable && pkgs.stdenv.hostPlatform.isLinux) {
    wayland.windowManager.hyprland = {
      enable = true;
      # Hyprland 0.57 dropped hyprlang: it reads only hyprland.lua and, when
      # that is missing, writes its own default config over our settings.
      configType = "lua";

      # Under UWSM the start hook HM emits (stop + start hyprland-session.target)
      # propagates the stop to graphical-session.target and ends the session
      # seconds after login. UWSM already exports the env and owns the targets.
      systemd.enable = !(osConfig.programs.hyprland.withUWSM or false);

      # Rendered as hl.plugin.load(...) at the top of hyprland.lua, so plugins
      # load during config parse instead of racing UWSM via exec-once.
      plugins = allPlugins;

      settings = {
        config = {
          general = {
            layout = "dwindle";
            gaps_in = 4;
            gaps_out = 8;
          };

          input = {
            kb_layout = "us";
            follow_mouse = 1;
          };

          animations.enabled = true;

          plugin.overview = {
            panelHeight = 250;
            panelBorderWidth = 0;
            workspaceMargin = 5;
            centerAligned = 1;
            affectStrut = 0;
            disableBlur = 1;
            panelColor = "rgb(111111)";
          };
        };

        gesture = [
          {
            fingers = 3;
            direction = "horizontal";
            action = "workspace";
          }
        ];

        bind = kb.binds ++ [
          {
            _args = [
              "switch:Lid Switch"
              (lib.generators.mkLuaInline ''hl.dsp.exec_cmd("noctalia msg session lock")'')
              { locked = true; }
            ];
          }
        ];

        monitor = [
          {
            output = "";
            mode = "preferred";
            position = "auto";
            scale = 1;
          }
        ];

        workspace_rule = [
          {
            workspace = "1";
            persistent = true;
            default = true;
          }
          {
            workspace = "2";
            persistent = true;
          }
          {
            workspace = "3";
            persistent = true;
          }
        ];

        curve = {
          _args = [
            "ease"
            {
              type = "bezier";
              points = [
                [
                  0.25
                  0.1
                ]
                [
                  0.25
                  1.0
                ]
              ];
            }
          ];
        };

        animation = [
          {
            leaf = "workspaces";
            enabled = false;
          }
          {
            leaf = "windows";
            enabled = true;
            speed = 3;
            bezier = "ease";
          }
          {
            leaf = "fade";
            enabled = true;
            speed = 4;
            bezier = "ease";
          }
        ];

        window_rule = [
          (windowRule "vicinae" "^([Vv]icinae|org\\.vicinaehq\\.vicinae)$" {
            float = true;
            center = true;
          })
          (windowRule "wezterm" "^(org\\.wezfurlong\\.wezterm)$" { workspace = "1"; })
          (windowRule "wezterm-border" "^(org\\.wezfurlong\\.wezterm)$" {
            enabled = false;
            border_size = 2;
            border_color = borderGradient;
          })
          (windowRule "kitty-border" "^(kitty)$" {
            enabled = false;
            border_size = 2;
            border_color = borderGradient;
          })
          (windowRule "chrome" "^([Gg]oogle-chrome)$" { workspace = "2"; })
          (windowRule "discord" "^([Dd]iscord)$" { workspace = "3"; })

          # No focus border when a window is alone: one tiled window on the
          # workspace (w[tv1]) or a fullscreen/maximized one (f[1]).
          {
            name = "no-border-single";
            match = {
              float = false;
              workspace = "w[tv1]";
            };
            border_size = 0;
          }
          {
            name = "no-border-maximized";
            match = {
              float = false;
              workspace = "f[1]";
            };
            border_size = 0;
          }
        ];
      };
    };

    # Ensures Chrome and other apps that respect XDG color-scheme use dark mode.
    # Noctalia's syncGsettings will keep this in sync at runtime; this seeds
    # the value before noctalia has started on a fresh session.
    dconf.settings."org/gnome/desktop/interface" = {
      color-scheme = "prefer-dark";
      gtk-theme = "adw-gtk3";
    };

    xdg.mime.enable = true;

    # The HM hyprland module auto-enables xdg.portal with only
    # xdg-desktop-portal-hyprland in extraPortals, and emits an
    # ~/.config/environment.d/10-home-manager.conf line pinning
    # NIX_XDG_DESKTOP_PORTAL_DIR to the user-profile portal dir. That
    # value wins over the system-level one set by /etc/set-environment,
    # so the portal frontend never finds gtk.portal even though the NixOS
    # xdg.portal module installs it system-wide. Without the gtk backend,
    # org.freedesktop.portal.Settings is missing entirely and noctalia's
    # color-scheme dconf writes never reach kitty / libadwaita subscribers.
    # Re-add gtk here so the user profile aggregates both portals.
    xdg.portal = {
      enable = true;
      extraPortals = [ pkgs.xdg-desktop-portal-gtk ];
      config.hyprland = {
        default = [
          "gtk"
          "hyprland"
        ];
      };
    };

    home.packages = [
      pkgs.hyprshot
      pkgs.hyprpicker
      pkgs.wf-recorder
      pkgs.gpu-screen-recorder
    ];
  };
}
