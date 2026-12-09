# The unpacked Chrome extension plus its stable extension ID. `$out` is the
# extension folder, and `$out/extension-id` holds the fixed ID.
{
  lib,
  buildNpmPackage,
  openssl,
}:

buildNpmPackage {
  pname = "passman-extension";
  version =
    (builtins.fromJSON (builtins.readFile ../../../extension/packaging/manifest.json)).version;

  src = ../../../extension;
  npmDepsHash = import ./npm-deps-hash.nix;
  npmBuildScript = "build:extension";

  nativeBuildInputs = [ openssl ];

  extensionIdScript = ./extension-id.sh;
  manifestKey =
    (builtins.fromJSON (builtins.readFile ../../../extension/packaging/manifest.json)).key;

  installPhase = builtins.readFile ./install.sh;

  meta = {
    description = "Passman unpacked Chrome extension";
    platforms = lib.platforms.linux;
  };
}
