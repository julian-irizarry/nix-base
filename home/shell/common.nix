{
  home.shellAliases = {
    nd = "nix develop -vvv";
    ls = "eza -a --icons=always";
    ll = "eza -lhag --icons=always";
    diff = "diff --color=auto";
    ip = "ip -color=auto";

    # These replace oh-my-zsh's git plugin aliases of the same name in zsh,
    # so gp means pull in both shells.
    gst = "git status";
    "gca!" = "git commit -v -a --amend";
    gp = "git pull";
    gps = "git push";
    gpsu = "git push -u origin HEAD";
    gcm = "git commit -m";
    gcb = "git checkout -b";
    gco = "git checkout";
    gd = "git diff";
    gds = "git diff --staged";
  };

  home.sessionVariables.GTEST_COLOR = "1";
}
