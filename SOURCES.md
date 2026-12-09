# Passman sources and build

The [external research](research/README.md) provides background and test
scenarios. The [ADRs](docs/adr/README.md) and [design](docs/design.md) govern
Passman. The project implements its own detector, rules, filler, Chrome
adapter, native protocol, and Go broker. The implementation contains no copied
upstream extension source, model parameters, or vocabulary tables. Add a
file, revision, license, and notice record before importing upstream material.

[package.json](extension/package.json) pins the direct development dependencies.
[package-lock.json](extension/package-lock.json) records the exact versions and integrity
values. TypeScript, esbuild, and the Node and Chrome type declarations use MIT.
Playwright uses Apache-2.0. Keep dependency notices with distributed packages.

The broker [go.mod](broker/go.mod) requires Go 1.26 and has the direct external
module dependencies listed below. The [`rbw` adapter](broker/rbw.go) uses subprocess calls to list
metadata with `rbw list --raw` and to read one item with `rbw get --raw` after
approval. It decodes only the fields that it needs. The `rbw` agent owns its
account and unlock dialog. See the [broker command notes](broker/README.md#rbw-adapter)
for the command contract and its limits.

| Go module | Version | License | Purpose |
| --- | --- | --- | --- |
| `github.com/godbus/dbus/v5` | v5.2.4 | BSD-2-Clause | System bus client for the [logind sleep watcher](broker/sleep_linux.go). |
| `golang.org/x/net` | v0.47.0 | BSD-3-Clause | `publicsuffix` package: the Public Suffix List for the Base domain match type ([`urimatch.go`](broker/urimatch.go)). |
| `golang.org/x/sys` | v0.48.0 | BSD-3-Clause | Indirect dependency of `dbus/v5`, `x/crypto`, `x/net`, and `x/term`. |
| `golang.org/x/crypto` | v0.46.0 | BSD-3-Clause | scrypt hash for the [vault PIN helper](broker/cmd/passsman-pin/main.go). |
| `golang.org/x/term` | v0.46.0 | BSD-3-Clause | No-echo PIN read from the terminal in the PIN helper. |

## Dux plugin

The [Dux plugin](dux/README.md) is a separate front end. It holds only the
view, the keyboard model and the socket client for `passman-dux/7`. Dux does
not read the vault; the broker does. Dux runs `rbw unlock`, when the user
clicks the red icon, and `rbw lock` for the Lock action.

| Item | Value |
| --- | --- |
| Upstream | [`github.com/coldi1337/dms-bitwarden-cli`](https://github.com/coldi1337/dms-bitwarden-cli) |
| Revision | `fae8cc8299d5fc382cf99f03f18d8bcfb0f1dc82` |
| License | MIT (Copyright (c) 2026 David Spencer; coldi1337) |

Files whose view structure, look or keyboard model are taken from the upstream
project (each starts with a source comment):

| File | Upstream source |
| --- | --- |
| [`dux/PassmanWidget.qml`](dux/PassmanWidget.qml) | `Panel.qml` (popout shell) |
| [`dux/components/PanelHeader.qml`](dux/components/PanelHeader.qml) | `DmsUi/PanelHero.qml` |
| [`dux/components/StatusNotice.qml`](dux/components/StatusNotice.qml) | `StatusNotice.qml` |
| [`dux/components/ItemRow.qml`](dux/components/ItemRow.qml) | `Panel.qml` (list delegate) |
| [`dux/components/DetailField.qml`](dux/components/DetailField.qml) | `DetailField.qml`, `SecretField.qml` |
| [`dux/screens/ApproveScreen.qml`](dux/screens/ApproveScreen.qml) | `Panel.qml` (approval view) |
| [`dux/screens/ExplorerScreen.qml`](dux/screens/ExplorerScreen.qml) | `Panel.qml` (explorer view) |
| [`dux/screens/DetailScreen.qml`](dux/screens/DetailScreen.qml) | `Panel.qml` (detail view) |
| [`dux/screens/StatusScreen.qml`](dux/screens/StatusScreen.qml) | `Panel.qml` (empty and status overlays) |
| [`dux/components/QuickBar.qml`](dux/components/QuickBar.qml) | `Panel.qml` (quick bar) |
| [`dux/components/FilterTile.qml`](dux/components/FilterTile.qml) | `VaultFilterButton` |
| [`dux/components/kit/Style.qml`](dux/components/kit/Style.qml) | `DmsUi/Style.qml` |
| [`dux/components/kit/DmsColor.qml`](dux/components/kit/DmsColor.qml) | `DmsUi/DmsColor.qml` |
| [`dux/components/kit/Border.qml`](dux/components/kit/Border.qml) | `DmsUi/Border.qml` |
| [`dux/components/kit/BorderSurface.qml`](dux/components/kit/BorderSurface.qml) | `DmsUi/BorderSurface.qml` |
| [`dux/components/kit/PanelActionButton.qml`](dux/components/kit/PanelActionButton.qml) | `DmsUi/PanelActionButton.qml` |
| [`dux/components/kit/PanelSectionHeader.qml`](dux/components/kit/PanelSectionHeader.qml) | `DmsUi/PanelSectionHeader.qml` |
| [`dux/components/kit/PanelSeparator.qml`](dux/components/kit/PanelSeparator.qml) | `DmsUi/PanelSeparator.qml` |
| [`dux/components/kit/PanelToolTip.qml`](dux/components/kit/PanelToolTip.qml) | `DmsUi/PanelToolTip.qml` |
| [`dux/components/kit/Button.qml`](dux/components/kit/Button.qml) | `DmsUi/Button.qml` |

No `bw` command logic and no Rust helper code was taken. The full MIT text and
the file list are in [`dux/THIRD-PARTY-NOTICES.md`](dux/THIRD-PARTY-NOTICES.md).

## Extension icons

The Chrome extension uses [Material Design Icons](https://github.com/Templarian/MaterialDesign-SVG)
(MDI) glyphs: shield-half-full, key-variant, file-document-outline, account,
clock-outline, refresh, close, information, alert-circle, lock, robot and
check. The SVG files are committed under
[`extension/packaging/icons/mdi/`](extension/packaging/icons/mdi/) and used as
CSS masks with `currentColor`, so no remote font or URL is loaded under the
extension CSP.

| Item | Value |
| --- | --- |
| Source | [`Templarian/MaterialDesign-SVG`](https://github.com/Templarian/MaterialDesign-SVG) |
| Revision | `9e04201d4557e729822fb57f62a316c3dea1d4a8` |
| Files | `extension/packaging/icons/mdi/*.svg`, `extension/packaging/icons/mdi/LICENSE` |
| License | Apache-2.0 (full text in `extension/packaging/icons/mdi/LICENSE`) |
| Copyright | Material Design Icons (Templarian and contributors) |

The separate Chrome toolbar PNGs (`icon-16.png` ... `icon-128.png`) are still
rendered from [`extension/packaging/icons/passman.svg`](extension/packaging/icons/passman.svg),
which draws the Material Symbols "key" glyph (Google, Apache-2.0) on the Dux
primary colour. The popup itself uses only the MDI glyphs above.

## Extension font

The popup bundles [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)
Regular 400 and Bold 700 as woff2, with its OFL licence. [`theme.css`](extension/packaging/theme.css)
declares the `@font-face` rules and uses the stack `"JetBrains Mono",
ui-monospace, monospace`.

| Item | Value |
| --- | --- |
| Source | [`JetBrains/JetBrainsMono` v2.304 release](https://github.com/JetBrains/JetBrainsMono/releases/tag/v2.304) |
| Files | `extension/packaging/fonts/JetBrainsMono-Regular.woff2`, `JetBrainsMono-Bold.woff2`, `OFL.txt` |
| License | SIL Open Font License 1.1 |
| Copyright | The JetBrains Mono Project Authors |

## Build and test

Install dependencies with `npm ci` from `extension/`.

| Command | Output or check |
| --- | --- |
| `npm run build:extension` | Development package in `build/extension/`. |
| `npm run typecheck` | Source types. |
| `npm run typecheck:tests` | Test types. |
| `npm run test:unit` | Unit tests and corpus structure. |
| `npm run test:browser` | Test and development packages, then the Playwright suite. |

From `broker/`, run `go test -race ./...` and `go build ./cmd/...`. The
[browser setup](extension/tests/README.md#run-the-tests) shows how to build the specific
test binaries that Playwright loads. See the [package notes](extension/packaging/README.md)
for the unpacked extension. The Dux plugin tests are in the
[Dux README](dux/README.md#tests).

Release evidence should record the source commit, dependency lock, tool and
browser versions, artifact hashes, dependency notices, and test results.
See [implementation status](docs/implementation-status.md) for remaining integration
and live checks.

## Nix

The [flake](flake.nix) builds the broker, the Dux plugin and the extension. The
module sources are in [nix/](nix/). Run these commands from the repository root.

| Command | Output or check |
| --- | --- |
| `nix build .#broker` | The Go broker, relay and PIN helper. |
| `nix build .#dux-plugin` | The Dux plugin folder with the command paths replaced. |
| `nix build .#extension` | The unpacked extension and the stable extension ID. |
| `nix flake check` | The broker, extension, Dux and extension-ID checks. |
| `nix develop` | Go, Node.js, Qt declarative and just. |

The extension ID comes from the manifest `key`. The committed file
[extension/packaging/extension-id](extension/packaging/extension-id) holds it,
and a check keeps it in sync. Do not edit the ID by hand.
