{
  config,
  pkgs,
  osConfig ? null,
  ...
}:

let
  switchCommand = import ./nh-switch.nix { inherit config osConfig; };
  nixDaemonProfile = "/nix/var/nix/profiles/default/etc/profile.d/nix-daemon.fish";
  localConfig = "${config.xdg.configHome}/fish/local.fish";
in
{
  programs.fish = {
    enable = true;

    plugins = [
      {
        name = "fifc";
        inherit (pkgs.fishPlugins.fifc) src;
      }
      {
        name = "autopair";
        inherit (pkgs.fishPlugins.autopair) src;
      }
    ];

    # nixpkgs fish reads its own etc/fish, not /etc/fish, so it never sees the
    # PATH setup the Nix installer ships for fish. Terminals started from the
    # macOS Dock inherit launchd's minimal PATH.
    shellInit = ''
      test -e ${nixDaemonProfile}; and source ${nixDaemonProfile}
    '';

    interactiveShellInit = ''
      set -g fish_greeting
      # zsh's fast-syntax-highlighting colors commands green and keywords yellow.
      set -g fish_color_command green
      set -g fish_color_keyword yellow
      __osc7_cwd
      test -f ${localConfig}; and source ${localConfig}
    '';

    binds = {
      # kitty, wezterm, and herdr send Shift+Enter as CSI-u (\e[13;2u), which
      # fish decodes as shift-enter. Alt+Enter still inserts a newline.
      "shift-enter".command = "accept-autosuggestion";
      # fifc binds Tab when its conf.d loads, but autopair rebinds Tab once
      # the key bindings load. fish_user_key_bindings runs after both.
      tab.command = "_fifc";
    };

    functions = {
      # Rings the bell after commands that take 5s or longer so wezterm's
      # visual_bell + inactive_tab_alert can surface it.
      __notify_long_command = {
        onEvent = "fish_postexec";
        body = "test $CMD_DURATION -ge 5000; and printf \\a";
      };
      # Reports the cwd so wezterm and herdr open new panes here. fish 4
      # emits OSC 133 prompt marks itself, but not OSC 7.
      __osc7_cwd = {
        onVariable = "PWD";
        body = "test -t 1; and printf '\\e]7;file://%s%s\\a' $hostname (string escape --style=url -- $PWD)";
      };
      ag = "commandline -r -- $history[1]";
      # Prefills the command so extra flags (e.g. `-- --override-input ...`)
      # can be appended. Uses NH_FLAKE, or the current directory if unset.
      hms = ''
        set -l flake .
        set -q NH_FLAKE; and set flake $NH_FLAKE
        commandline -r "${switchCommand "$flake"}"
      '';
    };
  };

  # herdr launches fish as a login shell on macOS and sets SHELL to it.
  # Claude Code's Bash tool needs bash or zsh, so pin it to the zsh that
  # reads ~/.zshrc.
  home.sessionVariables.CLAUDE_CODE_SHELL = "${config.programs.zsh.package}/bin/zsh";
}
