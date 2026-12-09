# NixOS side of Passman: the root-owned broker and relay configuration in
# /etc/passsman, the system-wide Chrome and Chromium native host manifests,
# and the persistent state directory. The user service and sockets come from
# the Home Manager module, which this module enables for the account.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.programs.passman;
  broker = pkgs.callPackage ../../packages/broker { };
  home = config.users.users.${cfg.account}.home;
  stateDir = "${home}/.local/state/passman";
  extensionOrigin = "chrome-extension://${cfg.extensionId}/";

  nativeHostManifest = builtins.toJSON {
    name = "com.kx71.passsman";
    description = "Passman native host";
    path = lib.getExe' broker "passsman-bridge";
    type = "stdio";
    allowed_origins = [ extensionOrigin ];
  };

  # Fields of HostConfig in broker/host.go. The broker rejects unknown fields
  # and paths that are not clean and absolute.
  hostConfig = {
    inherit extensionOrigin;
    inherit (cfg) account;
    vaultPinHelper = lib.getExe' broker "passsman-pin";
    vaultPinStore = "${stateDir}/pin";
    rbw = lib.getExe pkgs.rbw;
    rbwCache = "${home}/.cache/rbw/${cfg.rbwCacheFile}";
    attemptsPath = "${stateDir}/attempts.json";
    # Field mappings (Jev and manual), written atomically by the broker.
    mappingsPath = "${stateDir}/mappings.json";
    # Jev (TypeSafe) API key for "Ask Jev". Read by the broker only.
    inherit (cfg) jevKeyFile;
    # Diagnostic `diag:` lines in the journal. Read them with
    # `journalctl --user -u passsman-host`.
    inherit (cfg) diagnostics;
    # One-time code after a fill: the broker copies with wl-copy.
    wlCopy = "${pkgs.wl-clipboard}/bin/wl-copy";
    # Bounds the rbw code read and the wl-copy run.
    timeout = "${pkgs.coreutils}/bin/timeout";
    relayExecutable = lib.getExe' broker "passsman-bridge";
  };
in
{
  options.programs.passman = {
    enable = lib.mkEnableOption "the Passman broker, Chrome native host, and extension";

    # Fixed by the public `key` in the Passman extension manifest.
    extensionId = lib.mkOption {
      type = lib.types.strMatching "[a-p]{32}";
      default = lib.removeSuffix "\n" (builtins.readFile ../../../extension/packaging/extension-id);
      description = "Chrome extension ID of the loaded unpacked Passman extension.";
    };

    account = lib.mkOption {
      type = lib.types.str;
      default = "chuck";
      description = "User account that runs the broker (also the PIN verifier account).";
    };

    rbwCacheFile = lib.mkOption {
      type = lib.types.str;
      default = "https%3A%2F%2Fvault.example.com:alice@example.com.json";
      description = "File name of the rbw vault cache in ~/.cache/rbw.";
    };

    jevKeyFile = lib.mkOption {
      type = lib.types.strMatching "/.*";
      default = "/run/secrets/api_keys/typesafe_ai";
      description = "Absolute path of the Jev (TypeSafe) API key file that the broker reads for Ask Jev.";
    };

    diagnostics = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "The broker writes one `diag:` journal line per diagnostic event from the extension. Origins and fixed codes only.";
    };
  };

  config = lib.mkIf cfg.enable {
    # Both files must be root-owned and not writable by group or others.
    environment.etc."passsman/host.json" = {
      text = builtins.toJSON hostConfig;
      mode = "0444";
    };
    environment.etc."passsman/native-bridge.json" = {
      text = builtins.toJSON { inherit extensionOrigin; };
      mode = "0444";
    };

    # Chrome with a custom --user-data-dir ignores ~/.config/*/NativeMessagingHosts,
    # so the native host manifest is installed system-wide for both browsers.
    environment.etc."opt/chrome/native-messaging-hosts/com.kx71.passsman.json" = {
      text = nativeHostManifest;
      mode = "0444";
    };
    environment.etc."chromium/native-messaging-hosts/com.kx71.passsman.json" = {
      text = nativeHostManifest;
      mode = "0444";
    };

    # PIN store, attempt counter, and field mappings. / is rolled back on
    # every boot, but /home is its own dataset and survives.
    systemd.tmpfiles.rules = [
      "d ${stateDir} 0700 ${cfg.account} ${config.users.users.${cfg.account}.group} -"
    ];

    home-manager.users.${cfg.account}.services.passman.enable = true;
  };
}
