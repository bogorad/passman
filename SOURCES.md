# Implementation sources and build

The supplied [research](research/README.md) is the behavior specification.
The contracts, detector, Chrome adapter, filler, flow/rule components, extension
entrypoints and Go broker are project implementations of that specification.
The current reuse declaration records no copied upstream extension source,
model parameters or vocabulary tables. The localized pattern file identifies
its data as original. Add an exact file/revision/license record before importing
any upstream artifact; the report's source register is not an import license.

Direct development dependencies are pinned in [package.json](package.json);
[package-lock.json](package-lock.json) records the exact dependency resolution
and integrity values. TypeScript and esbuild use MIT; Playwright uses
Apache-2.0; the Node and Chrome type declarations use MIT. Keep dependency
notices when distributing packages. Future copied artifacts need a record of
the upstream commit, file, license, modifications and notices before import.

The native [go.mod](native/go.mod) declares Go 1.24 and currently has no external
module dependencies. The host adapter uses standard-library interfaces rather
than embedding a third-party vault client. `native/rbw.go` contains the real
command adapter: metadata-only `rbw list --raw` and exact-UUID field reads after
host approval, with cache-revision checks and cancellation. It assumes the
host's pre-generated account and host-only pinentry provider; this source has
not installed or exercised a live vault. The fixture backend remains synthetic
and must not be described as the production backend.

The September 5 separate vault-PIN ruling changes host prompt and verifier
composition. Previous shared-desktop-PIN adapter checks do not prove the new
behavior. The interactive test host now uses the real `HostUI`, with a synthetic
PIN verifier and an optional authenticated socket/host-lock observer. Production
desktop integration and separate vault-PIN provisioning remain work; no
generated credential or desktop PIN changed here.

From this directory on HPE, install with
`npm ci --ignore-scripts --no-audit --no-fund`, then use these package targets:

| Target | Result |
| --- | --- |
| `npm run build:extension` | Bundled development extension in `build/extension/`. |
| `npm run typecheck` and `npm run typecheck:tests` | Source and test type checks. |
| `npm run test:unit` | Contract, detector, lifecycle-policy, fill, flow, rule and corpus checks selected by the package script. |
| `npm run test:browser` | Builds the test-only extension and actual prototype, then runs the Chromium suite. |

Set `PASSSMAN_CHROMIUM_EXECUTABLE` to an absolute Chromium executable path.
Node and Chromium can come from the project's pinned Nixpkgs revision
`531670d871c0e29724a02f3cbcac170adc65b58c`.

From `native/` on HPE, `go test -race ./...` checks the native packages.
Build each binary with `go build -o ../build/<name> ./cmd/<name>`:
`passsman-host`, `passsman-bridge`, `passsman-fixture-host`, and
`passsman-e2e-shim`, and `passsman-interactive-host`. The
configurable fixture provides denial cases; the separate E2E shim always
approves valid synthetic requests. The interactive host uses real Zenity
decisions with synthetic credentials; enable its isolated X11 browser cases
with `PASSSMAN_INTERACTIVE_UI_TESTS=1` and the display/Zenity settings in the
[native contract](native/README.md#interactive-host-and-authenticated-room-socket).
None of these three test hosts can access a real vault or replace the
production native host. The production `passsman-host` composition and
socket/service templates are source-only until installed with protected host
configuration, room mounts, exact extension identity, pending key and flow
adapters. See [native/README.md](native/README.md).

Build outputs and isolated profiles stay under ignored `build/` and `tmp/`.
The browser suite uses disposable profiles and distinct test/prototype entry
points. It does not use a person's installed profile. See
[tests/README.md](tests/README.md) for test classification and
[packaging/README.md](packaging/README.md) for the unpacked development package.
No local build or test runs on nix-sp.

[IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md) separates source components
from remaining integration and acceptance. Final release evidence must name the
source commit, package lock, tool/browser versions, artifact hashes, applicable
notices and exact test results. A successful source build is not proof of the
intended Internet/Developer installation, a completed vault operation or a
production release.
