{ config, lib, ... }:

{
  imports = [
    ./cosmic.nix
    ./hyprland.nix
  ];

  config = lib.mkMerge [
    {
      assertions = [
        {
          assertion =
            config.sys.role != "server"
            || !(config.sys.desktop.cosmic.enable || config.sys.desktop.hyprland.enable);
          message = "sys.role = \"server\" cannot enable a desktop (sys.desktop.*).";
        }
      ];
    }
    (lib.mkIf (config.sys.desktop.cosmic.enable || config.sys.desktop.hyprland.enable) {
      environment.sessionVariables = {
        NIXOS_OZONE_WL = "1";
        MOZ_ENABLE_WAYLAND = "1";
        SDL_VIDEODRIVER = "wayland";
      };
    })
  ];
}
