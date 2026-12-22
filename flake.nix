{
  description = "Base NixOS + home-manager module library";

  nixConfig = {
    extra-substituters = [ "https://noctalia.cachix.org" ];
    extra-trusted-public-keys = [
      "noctalia.cachix.org-1:pCOR47nnMEo5thcxNDtzWpOxNFQsBRglJzxWPp3dkU4="
    ];
  };

  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixos-unstable";
    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # Vicinae ships its own home-manager module via homeManagerModules.default.
    # We pass pkgs.vicinae as the package (skips upstream's cachix), so we can
    # let inputs.nixpkgs.follows pin matching so the module version lines up.
    vicinae = {
      url = "github:vicinaehq/vicinae";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # nixGL wraps GPU apps so libGL/libEGL can find system drivers on non-NixOS.
    # Consumed via targets.genericLinux.nixGL; remove when migrating to NixOS.
    nixGL = {
      url = "github:nix-community/nixGL";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    determinate.url = "https://flakehub.com/f/DeterminateSystems/determinate/3";
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # mbx: shared rustc output cache and pruned target/ dirs across checkouts.
    mr-boxington = {
      url = "github:jdx/mr-boxington";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    noctalia = {
      url = "github:noctalia-dev/noctalia-shell";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    # Prebuilt weekly nix-index database: command-not-found suggestions and
    # comma (`, <cmd>`) without a local nix-index run.
    nix-index-database = {
      url = "github:nix-community/nix-index-database";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    inputs@{
      self,
      nixpkgs,
      home-manager,
      treefmt-nix,
      vicinae,
      nixGL,
      determinate,
      disko,
      noctalia,
      nix-index-database,
      ...
    }:
    let
      sharedInputs = { inherit determinate disko; };

      # Self-contained: carries the third-party modules and inputs nix-base's
      # own modules need, so consumers can import homeModules.default /
      # nixosModules.default without going through mkHome / mkSystem.
      homeModule =
        { lib, pkgs, ... }:
        {
          imports = [
            ./home
            vicinae.homeManagerModules.default
            noctalia.homeModules.default
            nix-index-database.homeModules.default
          ];
          _module.args.nixBaseInputs = inputs;
          targets.genericLinux.nixGL.packages = lib.mkIf pkgs.stdenv.hostPlatform.isLinux nixGL.packages;
        };
      nixosModule = {
        imports = [
          ./nixos
          determinate.nixosModules.default
          disko.nixosModules.disko
        ];
      };

      mkHome = import ./lib/mkHome.nix {
        inherit
          nixpkgs
          home-manager
          inputs
          homeModule
          ;
      };
      mkSystem = import ./lib/mkSystem.nix {
        inherit
          nixpkgs
          home-manager
          inputs
          nixosModule
          homeModule
          ;
        nixosInputs = sharedInputs;
      };

      supportedSystems = [
        "x86_64-linux"
        "aarch64-darwin"
      ];
      forSupportedSystems = f: nixpkgs.lib.genAttrs supportedSystems (system: f system);

      treefmtFor = system: treefmt-nix.lib.evalModule nixpkgs.legacyPackages.${system} ./treefmt.nix;

      smokeConfigs = mkHome {
        systems = supportedSystems;
        modules = [
          {
            home.username = "smoke-test";
            my.git.userName = "smoke";
            my.git.userEmail = "smoke@example.com";

            my.desktop.hyprland.enable = true;
          }
        ];
      };

      nixosSmokeConfig = mkSystem {
        system = "x86_64-linux";
        modules = [
          {
            sys.hostname = "smoke-test";
            sys.username = "smoke-test";

            sys.desktop.hyprland.enable = true;

            # Stub: smoke test has no real disk
            fileSystems."/" = {
              device = "/dev/null";
              fsType = "tmpfs";
            };
          }
        ];
      };

      nixosSmokeConfigDeterminate = mkSystem {
        system = "x86_64-linux";
        modules = [
          {
            sys.hostname = "smoke-test-determinate";
            sys.username = "smoke-test-determinate";
            sys.determinate.enable = true;
            sys.boot.loader = "grub";
            sys.boot.fido2Unlock.enable = true;
            sys.nix.trustedUsers = [ "smoke-test-determinate" ];
            sys.nix.extraSettings = {
              nix-219-compat = true;
              lazy-trees = false;
              builders-use-substitutes = true;
            };
            sys.nix.netrcFile = "/etc/nix/netrc";
            sys.nix.distributedBuilds = true;

            fileSystems."/" = {
              device = "/dev/null";
              fsType = "tmpfs";
            };
          }
        ];
      };

      nixosSmokeConfigHibernate = mkSystem {
        system = "x86_64-linux";
        modules = [
          (
            { lib, config, ... }:
            {
              sys.hostname = "smoke-test-hibernate";
              sys.username = "smoke-test-hibernate";
              sys.swap.size = 1024;
              sys.swap.path = "/swap/swapfile";
              sys.swap.enableHibernate = true;
              sys.swap.resumeOffset = 12345;

              fileSystems."/" = {
                device = "/dev/null";
                fsType = "tmpfs";
              };
              fileSystems."/swap" = {
                device = "/dev/disk/by-label/test-cryptroot";
                fsType = "btrfs";
                options = [
                  "subvol=@swap"
                  "noatime"
                ];
              };

              assertions = [
                {
                  assertion = lib.elem "resume_offset=12345" config.boot.kernelParams;
                  message = "expected 'resume_offset=12345' in boot.kernelParams";
                }
                {
                  assertion = config.boot.resumeDevice == "/dev/disk/by-label/test-cryptroot";
                  message = "expected boot.resumeDevice to resolve to the /swap mount device";
                }
              ];
            }
          )
        ];
      };

      nixosSmokeConfigServer = mkSystem {
        system = "x86_64-linux";
        modules = [
          (
            { lib, config, ... }:
            {
              sys.hostname = "smoke-test-server";
              sys.username = "smoke-test-server";
              sys.role = "server";

              fileSystems."/" = {
                device = "/dev/null";
                fsType = "tmpfs";
              };

              assertions = [
                {
                  assertion =
                    !(
                      config.services.pipewire.enable
                      || config.services.desktopManager.cosmic.enable
                      || config.networking.networkmanager.enable
                      || config.virtualisation.libvirtd.enable
                      || config.programs._1password-gui.enable
                    );
                  message = "expected sys.role = \"server\" to leave out desktop services";
                }
                {
                  assertion = config.networking.useNetworkd;
                  message = "expected sys.role = \"server\" to use systemd-networkd";
                }
                (
                  let
                    hm = config.home-manager.users.smoke-test-server;
                    names = map lib.getName hm.home.packages;
                  in
                  {
                    assertion =
                      !(
                        hm.programs.kitty.enable
                        || hm.programs.wezterm.enable
                        || hm.programs.vscode.enable
                        || hm.programs.vicinae.enable
                        || lib.elem "wl-clipboard" names
                      )
                      && lib.all (p: lib.elem p names) [
                        "strace"
                        "gdb"
                        "gcc-wrapper"
                        "go"
                      ]
                      && hm.programs.zsh.enable
                      && hm.programs.neovim.enable;
                    message = "expected the headless home profile: no GUI apps, debug tools and toolchains in";
                  }
                )
              ];
            }
          )
        ];
        homeModules = [
          {
            my.git.userName = "smoke";
            my.git.userEmail = "smoke@example.com";
            my.gui.enable = false;
            my.debugTools.enable = true;
            my.toolchains.enable = true;
          }
        ];
      };

      nixosVmTest = import ./nixos/tests {
        inherit
          nixpkgs
          home-manager
          nixosModule
          homeModule
          ;
      };

      # Catches Hyprland config breakage (renamed dispatchers, options) at
      # build time instead of at login. Hyprland 0.57 reads only Lua config
      # and lists every error under "Config parsing result". The verifier
      # doesn't run plugins, so their config keys ("plugin.overview.*") are
      # unknown here and ignored; everything else fails the check.
      hyprlandConfigCheck =
        system:
        let
          hm = smokeConfigs.${system};
          conf = hm.config.xdg.configFile."hypr/hyprland.lua".source;
        in
        hm.pkgs.runCommand "hyprland-config-check" { nativeBuildInputs = [ hm.pkgs.hyprland ]; } ''
          export HOME=$TMPDIR XDG_RUNTIME_DIR=$TMPDIR
          Hyprland --verify-config -c ${conf} > log 2>&1 || true
          if ! grep -q "Config parsing result" log; then
            cat log
            exit 1
          fi
          errors=$(sed -n '/Config parsing result/,$p' log \
            | tail -n +2 \
            | grep -v '^[[:space:]]*$' \
            | grep -v "unknown config key 'plugin\." || true)
          if [ -n "$errors" ]; then
            echo "$errors"
            exit 1
          fi
          touch $out
        '';
    in
    {
      homeModules.default = homeModule;
      nixosModules.default = nixosModule;

      lib = { inherit mkHome mkSystem; };

      formatter = forSupportedSystems (system: (treefmtFor system).config.build.wrapper);

      checks = forSupportedSystems (
        system:
        {
          home = smokeConfigs.${system}.activationPackage;
          formatting = (treefmtFor system).config.build.check self;
          herdr-mods =
            nixpkgs.legacyPackages.${system}.runCommand "herdr-mods-check"
              { nativeBuildInputs = [ nixpkgs.legacyPackages.${system}.nodejs ]; }
              ''
                node --test ${./home/desktop/herdr-desktop/mods}/*/*.test.mjs
                touch $out
              '';
        }
        // nixpkgs.lib.optionalAttrs (system == "x86_64-linux") {
          nixos = nixosSmokeConfig.config.system.build.toplevel;
          nixos-determinate = nixosSmokeConfigDeterminate.config.system.build.toplevel;
          nixos-hibernate = nixosSmokeConfigHibernate.config.system.build.toplevel;
          nixos-server = nixosSmokeConfigServer.config.system.build.toplevel;
          nixos-vm = nixosVmTest;
          hyprland-config = hyprlandConfigCheck system;
        }
      );
    };
}
