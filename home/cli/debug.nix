{
  config,
  pkgs,
  lib,
  ...
}:

lib.mkIf (config.my.debugTools.enable && pkgs.stdenv.hostPlatform.isLinux) {
  home.packages = with pkgs; [
    # Processes and tracing
    strace
    ltrace
    gdb
    valgrind
    lsof
    sysstat
    iotop-c
    numactl
    hwloc

    # Network
    tcpdump
    ethtool
    iperf3
    mtr
    socat

    # Disks and hardware health
    ncdu
    dust
    duf
    smartmontools
    nvme-cli
    lm_sensors

    # Load and benchmarks
    stress-ng
    fio
    pv
  ];
}
