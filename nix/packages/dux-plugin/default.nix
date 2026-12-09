# The Passman Dux plugin folder. The output is the plugin directory, so
# plugin.json sits at its root. The Dux build links one folder per plugin.
{
  lib,
  runCommand,
  rbw,
  wl-clipboard,
}:

runCommand
  "passman-dux-plugin-${(builtins.fromJSON (builtins.readFile ../../../extension/packaging/manifest.json)).version}"
  {
    src = ../../../dux;
    rbwCommand = "${lib.getExe rbw}";
    wlCopyCommand = "${wl-clipboard}/bin/wl-copy";
  }
  (builtins.readFile ./build.sh)
