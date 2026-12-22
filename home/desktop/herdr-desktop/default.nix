{
  config,
  lib,
  pkgs,
  ...
}:

let
  mods = lib.attrNames (builtins.readDir ./mods);
  app = path: ".config/herdr-app/${path}";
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
    home.packages = [ pkgs.herdr-desktop ];

    # The Threads layout. Everything else in the folder (settings.json, shared.json) is Herdr's to write.
    home.file = {
      ${app "layouts/threads.json"}.source = ./layouts/threads.json;
      ${app "keys.json"}.source = ./keys.json;
      ${app "programs.json"}.source = ./programs.json;
      ${app "my-icons"}.source = ./my-icons;
    }
    // lib.listToAttrs (
      map (name: lib.nameValuePair (app "mods/${name}") { source = ./mods + "/${name}"; }) mods
    );
  }
