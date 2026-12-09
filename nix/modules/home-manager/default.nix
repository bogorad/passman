# Home Manager side of Passman: the broker user service and the two sockets.
# The root-owned broker and relay configuration is in the NixOS module.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.passman;
  broker = pkgs.callPackage ../../packages/broker { };

  socket = name: {
    Unit.Description = "Passman ${name} socket";
    Socket = {
      ListenStream = "%t/passman/${name}.sock";
      SocketMode = "0600";
      DirectoryMode = "0700";
      FileDescriptorName = name;
      Service = "passsman-host.service";
      RemoveOnStop = true;
    };
    Install.WantedBy = [ "sockets.target" ];
  };
in
{
  options.services.passman = {
    enable = lib.mkEnableOption "the Passman user service and sockets";

    chromeExtensionLink = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = ''
        Copy the built Chrome extension into the real folder
        ~/.local/share/passman/chrome-extension on each activation. Load that
        folder once with "Load unpacked" in chrome://extensions. Each rebuild
        then replaces the files in the same folder; click the reload icon.
      '';
    };

    chromeExtensionDir = lib.mkOption {
      type = lib.types.str;
      default = "${config.xdg.dataHome}/passman/chrome-extension";
      defaultText = lib.literalExpression ''"''${config.xdg.dataHome}/passman/chrome-extension"'';
      description = ''
        The real folder (in the home, not in /nix/store) that receives the
        built extension. Chrome loads it with "Load unpacked".
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.user.sockets.passsman-native = socket "native";
    systemd.user.sockets.passsman-dux = socket "dux";

    # The broker needs the rbw agent socket in $XDG_RUNTIME_DIR, the rbw cache,
    # the system D-Bus (logind), ~/.local/state/passman (PIN store, attempts,
    # field mappings), the Jev key in /run/secrets, and outbound HTTPS to
    # api.typesafe.ai for Ask Jev (AF_INET, AF_INET6). Only options that need
    # no mount namespace are set. The service reads WAYLAND_DISPLAY from the
    # user manager environment; wl-copy needs it to reach the compositor.
    systemd.user.services.passsman-host = {
      Unit = {
        Description = "Passman broker (user service)";
        Requires = [
          "passsman-native.socket"
          "passsman-dux.socket"
        ];
        After = [
          "passsman-native.socket"
          "passsman-dux.socket"
        ];
      };
      Service = {
        Type = "simple";
        ExecStart = lib.getExe' broker "passsman-host";
        UMask = "0077";
        Restart = "on-failure";
        RestartSec = 5;
        TimeoutStopSec = 40;
        NoNewPrivileges = true;
        LockPersonality = true;
        RestrictSUIDSGID = true;
        RestrictRealtime = true;
        RestrictAddressFamilies = "AF_UNIX AF_INET AF_INET6";
      };
    };

    # passsman-pin on PATH for the PIN recipes. The Symbols Nerd Font supplies
    # the explorer glyphs; only enabled with the service.
    home.packages = [
      broker
      pkgs.nerd-fonts.symbols-only
    ];
    fonts.fontconfig.enable = true;

    # A fixed, real folder for the unpacked extension. Not a symlink: Chrome
    # resolves a link to its /nix/store target and would stay on that build.
    # The `key` in the manifest keeps the extension ID the same.
    home.activation.passmanChromeExtension = lib.mkIf cfg.chromeExtensionLink (
      lib.hm.dag.entryAfter [ "linkGeneration" ] ''
        run ${pkgs.bash}/bin/bash ${./install-extension.sh} \
          ${pkgs.callPackage ../../packages/extension { }} \
          ${lib.escapeShellArg cfg.chromeExtensionDir}
      ''
    );
  };
}
