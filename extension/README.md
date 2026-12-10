# Passman extension

This directory holds the Chrome extension and shared TypeScript components, the
packaging assets, and the unit and browser test suites. The extension finds
login forms and fills saved logins after Dux Shell approval. It holds no vault
data. The Go broker in [`../broker/`](../broker/README.md) owns vault access.

## Build and load

Install dependencies with `npm ci` from this directory. Then run
`npm run build:extension` to write the development package to
`build/extension/`. Load that directory as an unpacked extension in a
disposable desktop Chrome profile. Filling needs the `passsman-bridge` native
host and the broker user service. See [`../broker/README.md`](../broker/README.md).

## Test

- `npm run typecheck` checks the source types.
- `npm run typecheck:tests` checks the test types.
- `npm run test:unit` runs the unit tests and the corpus structure check.
- `npm run test:browser` builds the native test hosts from
  [`../broker`](../broker/), builds both extension packages, and runs the
  raw-CDP browser suite. See [`tests/README.md`](tests/README.md).

## Protocols

- The extension talks to the broker relay with the native protocol
  `passsman/9`. The [TypeScript contract](src/contracts/broker.ts) defines it.
  The [broker README](../broker/README.md#native-protocol) lists the message
  types and error codes.
- The content script, the worker and the popup exchange internal messages
  with the version `passsman-extension/2`. See
  [`src/extension/protocol.ts`](src/extension/protocol.ts).

## Documents

- [Design](../docs/design.md) covers form handling, broker protocol, and test
  design.
- [ADRs](../docs/adr/README.md) record the accepted decisions.
- [Packaging](packaging/README.md) covers the manifest, the native host
  manifest and the unpacked load.
- [Tests](tests/README.md) covers the corpus and the browser suites.
- [Threat model](../docs/threat-model.md) lists the Chrome permissions.
