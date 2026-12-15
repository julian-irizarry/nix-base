# Builds the `nh` command that switches this configuration from the given
# flake reference. NixOS-integrated home-manager has no standalone
# generation to switch; the system switch rebuilds it.
{ config, osConfig }:
flake:
if osConfig != null then
  "nh os switch ${flake}"
else
  "nh home switch ${flake} -c ${config.my.nh.homeConfiguration}"
