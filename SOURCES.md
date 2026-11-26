# Passman sources and build

The [external research](research/README.md) provides background and test
scenarios. The [ADRs](docs/adr/README.md) and [design](DESIGN.md) govern
Passman. The project implements its own detector, rules, filler, Chrome
adapter, native protocol, and Go broker. The implementation contains no copied
upstream extension source, model parameters, or vocabulary tables. Add a
file, revision, license, and notice record before importing upstream material.

[package.json](package.json) pins the direct development dependencies.
[package-lock.json](package-lock.json) records the exact versions and integrity
values. TypeScript, esbuild, and the Node and Chrome type declarations use MIT.
Playwright uses Apache-2.0. Keep dependency notices with distributed packages.

The native [go.mod](native/go.mod) requires Go 1.24 and has the direct external
module dependencies listed below. The [`rbw` adapter](native/rbw.go) uses subprocess calls to list
metadata and request specific fields after approval. The `rbw` agent owns its
account and unlock dialog. See the [native command notes](native/README.md#rbw-adapter)
for the command contract and its limits.

| Go module | Version | License | Purpose |
| --- | --- | --- | --- |
| `github.com/godbus/dbus/v5` | v5.2.4 | BSD-2-Clause | System bus client for the [logind sleep watcher](native/sleep_linux.go). |
| `golang.org/x/net` | v0.47.0 | BSD-3-Clause | `publicsuffix` package: the Public Suffix List for the Base domain match type ([`urimatch.go`](native/urimatch.go)). |
| `golang.org/x/sys` | v0.48.0 | BSD-3-Clause | Indirect dependency of `dbus/v5`, `x/crypto`, `x/net`, and `x/term`. |
| `golang.org/x/crypto` | v0.46.0 | BSD-3-Clause | scrypt hash for the [vault PIN helper](native/cmd/passsman-pin/main.go). |
| `golang.org/x/term` | v0.46.0 | BSD-3-Clause | No-echo PIN read from the terminal in the PIN helper. |

## Build and test

Install dependencies with `npm ci` from the repository root.

| Command | Output or check |
| --- | --- |
| `npm run build:extension` | Development package in `build/extension/`. |
| `npm run typecheck` | Source types. |
| `npm run typecheck:tests` | Test types. |
| `npm run test:unit` | Unit tests and corpus structure. |
| `npm run test:browser` | Test and development packages, then the Playwright suite. |

From `native/`, run `go test -race ./...` and `go build ./cmd/...`. The
[browser setup](tests/README.md#run-the-tests) shows how to build the specific
test binaries that Playwright loads. See the [package notes](packaging/README.md)
for the unpacked extension.

Release evidence should record the source commit, dependency lock, tool and
browser versions, artifact hashes, dependency notices, and test results.
See [implementation status](IMPLEMENTATION-STATUS.md) for remaining integration
and live checks.
