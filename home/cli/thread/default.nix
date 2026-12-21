{ pkgs, ... }:

let
  thread = pkgs.stdenvNoCC.mkDerivation {
    pname = "thread";
    version = "0.1.0";
    src = ./.;

    nativeBuildInputs = [ pkgs.makeWrapper ];
    buildInputs = [ pkgs.python3 ];
    nativeCheckInputs = [
      pkgs.python3
      pkgs.git
    ];

    dontBuild = true;
    doCheck = true;
    checkPhase = ''
      runHook preCheck
      python3 -m unittest -v test_thread
      runHook postCheck
    '';

    installPhase = ''
      runHook preInstall
      install -Dm755 thread.py $out/bin/thread
      wrapProgram $out/bin/thread --prefix PATH : ${pkgs.lib.makeBinPath [ pkgs.git ]}
      runHook postInstall
    '';

    meta.mainProgram = "thread";
  };
in
{
  # Threads: one folder per goal under ~/sources/threads, holding worktrees of several repos.
  home.packages = [ thread ];
}
