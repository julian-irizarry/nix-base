{ ... }:

{
  programs.oh-my-posh = {
    enable = true;
    enableZshIntegration = true;
    enableFishIntegration = true;
    settings = builtins.fromJSON (builtins.readFile ./omp.json);
  };
}
