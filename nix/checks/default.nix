# Per-system checks: broker Go tests, extension typecheck and unit tests,
# Dux Node and QML tests, and the extension ID sync check.
{
  pkgs,
  extensionId,
}:

let
  manifest = builtins.fromJSON (builtins.readFile ../../extension/packaging/manifest.json);
  npmDepsHash = import ../packages/extension/npm-deps-hash.nix;

  brokerTests = pkgs.callPackage ../packages/broker {
    doCheck = true;
    subPackages = [
      "."
      "cmd/passsman-host"
      "cmd/passsman-bridge"
      "cmd/passsman-pin"
    ];
  };

  extensionCheck =
    name: buildPhase:
    pkgs.buildNpmPackage {
      pname = "passman-extension-${name}";
      version = manifest.version;
      src = ../../extension;
      research = ../../research;
      inherit npmDepsHash;
      dontNpmBuild = true;
      inherit buildPhase;
      installPhase = builtins.readFile ./install-marker.sh;
    };
in
{
  broker = brokerTests;

  extension-typecheck = extensionCheck "typecheck" (builtins.readFile ./extension-typecheck.sh);
  extension-unit = extensionCheck "unit" (builtins.readFile ./extension-unit.sh);

  dux-node = pkgs.runCommand "passman-dux-node-tests" {
    src = ../../dux;
    productManifest = ../../extension/packaging/manifest.json;
    nativeBuildInputs = [ pkgs.nodejs ];
  } (builtins.readFile ./dux-node.sh);

  dux-qml = pkgs.runCommand "passman-dux-qml-tests" {
    src = ../../dux;
    nativeBuildInputs = [ pkgs.qt6.qtdeclarative ];
  } (builtins.readFile ./dux-qml.sh);

  extension-id = pkgs.runCommand "passman-extension-id-check" {
    extensionIdScript = ../packages/extension/extension-id.sh;
    manifestKey = manifest.key;
    committedFile = ../../extension/packaging/extension-id;
    nativeBuildInputs = [
      pkgs.openssl
      pkgs.coreutils
      pkgs.gnused
    ];
  } (builtins.readFile ./extension-id-sync.sh);
}
