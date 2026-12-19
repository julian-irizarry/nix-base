{
  config,
  lib,
  pkgs,
  ...
}:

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
  }
