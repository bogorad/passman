{
  description = "Passman: Chrome extension, Go broker, and Dux plugin";

  inputs.nixpkgs.url = "github:nixos/nixpkgs/379dd002b492fa9f22837b9b251d9257d78f02b9";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f (import nixpkgs { inherit system; }));
      extensionId = nixpkgs.lib.removeSuffix "\n" (builtins.readFile ./extension/packaging/extension-id);
      mkPackages =
        pkgs:
        let
          broker = pkgs.callPackage ./nix/packages/broker { };
        in
        {
          inherit broker;
          dux-plugin = pkgs.callPackage ./nix/packages/dux-plugin { };
          extension = pkgs.callPackage ./nix/packages/extension { };
          default = broker;
        };
    in
    {
      packages = forAllSystems mkPackages;

      homeManagerModules.default = import ./nix/modules/home-manager;
      nixosModules.default = import ./nix/modules/nixos;

      checks = forAllSystems (pkgs: import ./nix/checks { inherit pkgs extensionId; });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            go
            nodejs
            qt6.qtdeclarative
            just
          ];
        };
      });

      lib = {
        inherit extensionId;
      };
    };
}
