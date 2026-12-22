{
  lib,
  rustPlatform,
  fetchFromGitHub,
  pkg-config,
  oniguruma,
}:

let
  # Every folder in herdr-app/mods. The home module links each one, and
  # installPhase fails when upstream adds or drops one.
  mods = [
    "gitview"
    "gitview-agents"
    "gitview-ask"
    "gitview-diff"
    "gitview-keys"
    "gitview-mark"
    "gitview-sidebar"
    "gitview-tab"
    "gitview-tracing"
  ];
in
rustPlatform.buildRustPackage {
  pname = "herdr-gitview";
  version = "0.7.0-unstable-2026-12-21";

  src = fetchFromGitHub {
    owner = "ChmaraX";
    repo = "herdr-gitview";
    rev = "ec167de276ce591a041a460c39027fcf7e0c73cd";
    hash = "sha256-NjR58xn2iDMfhPbfw5SFAYWNJ6VEcwc9zFgOToDstf0=";
  };

  # An ordered stack from the herdr-gitview checkout, one commit per file:
  #   git diff <prev> <next> > home/desktop/herdr-desktop/gitview/<name>.patch
  # tree-sitter.patch adds crates, so it applies before vendoring.
  cargoPatches = [ ./tree-sitter.patch ];
  patches = [ ./colors.patch ];
  cargoHash = "sha256-BcLk/0dGqvNqX+KcGMDkYZRJkJZZKRf4Kmd4+njYnTw=";

  # syntect's onig_sys links the system oniguruma under nixpkgs' Rust builds.
  nativeBuildInputs = [ pkg-config ];
  buildInputs = [ oniguruma ];

  # The tests drive real git repos, a fake herdr and a headless nvim.
  doCheck = false;

  # The mods share files through symlinks; -L copies their targets.
  # The Preview's image cache goes in its mod folder, which the home module
  # links read-only from the store: move it under the app's data folder.
  postInstall = ''
    test "$(ls herdr-app/mods)" = "${lib.concatStringsSep "\n" mods}" || {
      echo "herdr-app/mods changed: update mods in package.nix" >&2
      ls herdr-app/mods >&2
      exit 1
    }
    substituteInPlace herdr-app/mods/gitview-diff/preview.js \
      --replace-fail '"mods/gitview-diff/.cache"' '"data/gitview-diff/cache"'
    mkdir -p $out/share/herdr-app
    cp -rL herdr-app/mods $out/share/herdr-app/mods
  '';

  passthru = { inherit mods; };

  meta = {
    description = "gitview for the Herdr app: changed files, diffs, staging and review notes";
    homepage = "https://github.com/ChmaraX/herdr-gitview";
    license = lib.licenses.mit;
    mainProgram = "herdr-gitview";
  };
}
