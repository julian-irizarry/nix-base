{ config, lib, ... }:

{
  security.polkit.enable = true;
  security.rtkit.enable = config.sys.role == "workstation";
  security.tpm2.enable = true;

  services.fprintd.enable = lib.mkIf config.sys.fingerprint.enable true;
}
