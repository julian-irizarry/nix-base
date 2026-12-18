{ config, lib, ... }:

let
  server = config.sys.role == "server";
in
{
  networking.hostName = config.sys.hostname;
  networking.networkmanager.enable = !server;
  networking.useNetworkd = lib.mkIf server (lib.mkDefault true);
  networking.firewall.enable = true;
}
