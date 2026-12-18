{
  config,
  lib,
  pkgs,
  ...
}:

{
  users.users.${config.sys.username} = {
    isNormalUser = true;
    shell = pkgs.zsh;
    extraGroups = [
      "wheel"
      "video"
      "render"
    ]
    ++ lib.optionals (config.sys.role == "workstation") [
      "networkmanager"
      "libvirtd"
    ];
  };

  programs.zsh.enable = true;
}
