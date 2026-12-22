{
  config,
  lib,
  pkgs,
  ...
}:

let
  mods = lib.attrNames (builtins.readDir ./mods);
  app = path: ".config/herdr-app/${path}";

  # Herdr only knows a blurred or a solid window, and macOS does blur it. Clear matches WezTerm.
  herdr-desktop =
    if pkgs.stdenv.hostPlatform.isDarwin then
      pkgs.herdr-desktop.overrideAttrs (old: {
        postPatch = old.postPatch + ''
          substituteInPlace src/window/titlebar.rs \
            --replace-fail 'WindowBackgroundAppearance::Blurred' 'WindowBackgroundAppearance::Transparent'
        '';
      })
    else
      pkgs.herdr-desktop;

  # keys.json replaces Herdr's whole keymap, its macOS cmd keys too.
  keys =
    if pkgs.stdenv.hostPlatform.isDarwin then
      (pkgs.formats.json { }).generate "herdr-keys.json" (
        lib.recursiveUpdate (lib.importJSON ./keys.json) (lib.importJSON ./keys.macos.json)
      )
    else
      ./keys.json;
in
# Herdr desktop app. Separate from the herdr CLI in home/cli/herdr: it drives
# herdr-core (pulled in by the package) and reads its own settings, keys.json
# and mods, not ~/.config/herdr/config.toml or herdr plugins. nixpkgs builds
# it for x86_64-linux, aarch64-linux and aarch64-darwin, and patches out the
# in-app updater, so nix owns updates.
lib.mkIf
  (
    config.my.gui.enable
    && config.my.herdr.desktop.enable
    && lib.meta.availableOn pkgs.stdenv.hostPlatform pkgs.herdr-desktop
  )
  {
    home.packages = [ herdr-desktop ];

    # The Threads layout. Everything else in the folder (settings.json, shared.json) is Herdr's to write.
    home.file = {
      ${app "layouts/threads.json"}.source = ./layouts/threads.json;
      ${app "keys.json"}.source = keys;
      ${app "programs.json"}.source = ./programs.json;
      ${app "my-icons"}.source = ./my-icons;
    }
    // {
      # herdr-core starts $SHELL otherwise, and the login shell is zsh.
      ".config/herdr-core/config.toml".source = (pkgs.formats.toml { }).generate "herdr-core.toml" {
        shell = [
          "${config.programs.fish.package}/bin/fish"
          "--login"
        ];
      };
    }
    // lib.listToAttrs (
      map (name: lib.nameValuePair (app "mods/${name}") { source = ./mods + "/${name}"; }) mods
    );
  }
