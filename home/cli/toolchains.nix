{
  config,
  pkgs,
  lib,
  ...
}:

# Adds to the base set in tools.nix (rustup, make, pkg-config, LLVM, LSPs).
lib.mkIf config.my.toolchains.enable {
  home.packages = with pkgs; [
    gcc
    cmake
    go
    python3
  ];
}
