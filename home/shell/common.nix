{
  home.shellAliases = {
    nd = "nix develop -vvv";
    ls = "eza -a --icons=always";
    ll = "eza -lhag --icons=always";
    diff = "diff --color=auto";
    ip = "ip -color=auto";
  };

  home.sessionVariables.GTEST_COLOR = "1";
}
