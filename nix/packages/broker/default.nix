# Passman Go broker, relay, and vault PIN helper. The synthetic test hosts
# (passsman-fixture-host, passsman-e2e-shim) are not part of this package.
{
  lib,
  buildGoModule,
  subPackages ? [
    "cmd/passsman-host"
    "cmd/passsman-bridge"
    "cmd/passsman-pin"
  ],
  doCheck ? false,
}:

buildGoModule {
  pname = "passman-broker";
  version =
    (builtins.fromJSON (builtins.readFile ../../../extension/packaging/manifest.json)).version;

  src = ../../../broker;
  inherit subPackages doCheck;

  vendorHash = "sha256-JUGessQCQUf7do5FozhzS3pmVE9mUudrVfJPGc1/StQ=";

  meta = {
    description = "Passman broker, Chrome relay, and vault PIN helper";
    mainProgram = "passsman-host";
    platforms = lib.platforms.linux;
  };
}
