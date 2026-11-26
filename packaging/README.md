# Passman development package

[manifest.json](manifest.json) defines the Manifest V3 package. Run
`npm run build:extension` from the repository root. It bundles `background.js`,
`content.js`, and `popup.js`, and copies the manifest, popup HTML, and CSS to
`build/extension/`. Load that directory as an unpacked extension in a
disposable desktop Chrome profile.

An unpacked extension has no native host by default. The current package can
detect forms and treats the missing host as unavailable. There is no browser
fallback for approval or release.

## Native host manifest

The fixed host name is `com.kx71.passsman`. In the
[template](native-host-manifest.template.json), replace the path placeholder
with the absolute native executable path. Replace the ID placeholder with
the exact extension ID. The manifest grants access to one extension origin.
The native launcher must check the same origin. The stable ID and target
install path are [open decisions](../open-decisions.md).

The current room bridge and socket are prototype code that the target
replaces. The existing manifest description still names that transport.
The target Go native host talks to Dux Shell over a local socket for
approval. See the [native README](../native/README.md).

Use synthetic hosts only in disposable test profiles. The interactive host
uses Zenity for real decisions with fake values. The test shim approves valid
synthetic requests automatically. Neither host supplies the Dux integration.

## Current behavior

- The field button and toolbar prepare a fill, request host approval,
  revalidate the targets, and fill once in the selected document.
- The toolbar can preview manual assignments and import reviewed mappings.
  Mappings change field interpretation. The host still controls release.
- Prototype generation, capture, and save controls exercise synthetic flows.
  The [v1 design](../DESIGN.md) limits the release to fill.
- Cross-origin fills need both host approval and frame exposure proof.
  The current content adapter abstains when proof is missing.

The [threat model](../THREAT-MODEL.md#current-chrome-permissions) lists current
permissions and their purpose. To remove a disposable setup, close the browser.
Remove its test profile and any fixture manifest you explicitly installed.
