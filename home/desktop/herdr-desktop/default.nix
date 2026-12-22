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

  # gitview takes over the Threads layout's Changes panel. Its installer
  # copies the mods and writes config.json; this links them instead.
  gitview = pkgs.callPackage ./gitview/package.nix { };
  herdrApp = lib.getExe' herdr-desktop "herdr-app";
  # gitview looks for config.json beside its own path to find herdr-app. Run
  # from the store it finds none, so the wrapper sets it. hc needs nothing:
  # the app puts the core it runs first on PATH for the mods.
  gitviewBin =
    pkgs.runCommand "herdr-gitview-app" { nativeBuildInputs = [ pkgs.makeBinaryWrapper ]; }
      ''
        makeBinaryWrapper ${lib.getExe gitview} $out/bin/herdr-gitview \
          --set-default GITVIEW_HERDR_APP ${herdrApp}
      '';
  gitviewConfig = (pkgs.formats.json { }).generate "gitview-config.json" {
    bin = lib.getExe' gitviewBin "herdr-gitview";
    herdr_app = herdrApp;
  };
  gitviewMods = lib.genAttrs gitview.mods (name: "${gitview}/share/herdr-app/mods/${name}") // {
    gitview = pkgs.runCommand "herdr-app-mod-gitview" { } ''
      cp -r ${gitview}/share/herdr-app/mods/gitview $out
      chmod u+w $out
      cp ${gitviewConfig} $out/config.json
    '';
  };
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
    home.packages = [
      herdr-desktop
      # `herdr-open <file>` previews a markdown, HTML or image file in a new tab (mods/file-preview).
      (pkgs.writeShellApplication {
        name = "herdr-open";
        runtimeInputs = [
          herdr-desktop
          pkgs.coreutils
          pkgs.jq
        ];
        text = builtins.readFile ./herdr-open.sh;
      })
    ];
    home.shellAliases.hopen = "herdr-open";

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
    )
    // lib.mapAttrs' (
      name: source: lib.nameValuePair (app "mods/${name}") { inherit source; }
    ) gitviewMods;
  }
