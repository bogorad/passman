# Passman development package

[manifest.json](manifest.json) defines the Manifest V3 package. Run
`npm run build:extension` from `extension/`. It bundles `background.js`,
`content.js`, and `popup.js`, and copies the manifest, popup HTML, and CSS to
`build/extension/`. Load that directory as an unpacked extension in a
disposable desktop Chrome profile.

The `version` in the manifest is the product version. See the version rule in
[AGENTS.md](../../AGENTS.md#version-numbers).

An unpacked extension has no native host by default. The current package can
detect forms and treats the missing host as unavailable. There is no browser
fallback for approval or release.

## Native host manifest

The fixed host name is `com.kx71.passsman`. In the
[template](native-host-manifest.template.json), replace the path placeholder
with the absolute path of the relay executable, `passsman-bridge`. Replace the
ID placeholder with the extension ID. The `key` in
[manifest.json](manifest.json) fixes the ID to
`gnedknoeakplbcecobhfcackkajkgmfh`. The manifest grants access to one
extension origin. The relay checks the same origin against
`/etc/passsman/native-bridge.json`. The target install path is an
[open decision](../../docs/open-decisions.md).

Chrome starts only the relay. The broker, `passsman-host`, is a systemd user
service with two socket units (`native` and `dux`) under `%t/passman/`. The
relay connects to `$XDG_RUNTIME_DIR/passman/native.sock`. The units and the
two configuration files are described in the
[native README](../../broker/README.md#processes-and-sockets). The
[unit templates](../../broker/passsman-host.service.in) are not installed on a
real desktop yet.

Use synthetic hosts only in disposable test profiles. They are the broker and
a fake Dux in one process. The test shim approves valid synthetic requests
automatically. Neither supplies the Dux integration.

## Current behavior

- The toolbar button shows the list of item names. There is no button in the
  page field. A pick asks the host for approval, revalidates the targets, and
  fills once in the selected document.
- On a one-time code page, the list shows "Fill one-time code — <name>" for
  the matching items that have TOTP.
- The toolbar can preview manual assignments and import reviewed mappings.
  Mappings change field interpretation. The host still controls release.
  Manual single-field fill uses the same name pick.
- The version 1 UI has no generation, capture, save, or lock controls.
- Cross-origin fills need both host approval and frame exposure proof.
  The current content adapter abstains when proof is missing.

The [threat model](../../docs/threat-model.md#current-chrome-permissions) lists current
permissions and their purpose. To remove a disposable setup, close the browser.
Remove its test profile and any fixture manifest you explicitly installed.
