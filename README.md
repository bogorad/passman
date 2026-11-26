# Passman

Passman is designed to fill saved logins in Google Chrome on the desktop.
The Chrome extension finds login forms. A Go broker owns vault access.
Dux Shell asks the user to approve each fill.

Version 1 is fill only. Generation and save, save or update of typed
credentials, one-time codes, and passkeys are out of scope. See
[implementation status](IMPLEMENTATION-STATUS.md) for what the code supports today.

## Fill a login

1. Click the button in the field or on the Chrome toolbar. Both show the
   descriptions of matching identities. The list shows only those descriptions.
2. Pick an identity. The extension sends its ID and the page origin to the
   broker. The form stays unchanged.
3. The broker asks Dux Shell to open a popup below the Passman icon. The popup
   shows the identity description and the site. If the icon is yellow, enter
   the separate six-digit vault PIN.
4. Check the site and description. Approve or deny. Each fill needs approval,
   even if there is only one match.
5. After approval, the broker reads the login values with `rbw`. The extension
   fills the selected form once and leaves submission to you.

## Vault icon

| Color | State | Click |
| --- | --- | --- |
| Red | `rbw unlocked` returns a non-zero code. | Run `rbw unlock`. `rbw` shows its own dialog. |
| Yellow | `rbw` is unlocked. The broker still needs the vault PIN. | Open the popup. |
| Green | `rbw` is unlocked. The broker has accepted the vault PIN. | Open the popup. |

When the icon is red, the Chrome list directs you to the Passman icon in
the Dux bar.

PIN authorization expires on suspend, hibernate, or broker restart.
See the [vault states and PIN ADR](docs/adr/vault-states-and-pin.md).

## Documents

| Document | Use |
| --- | --- |
| [ADRs](docs/adr/README.md) | Accepted decisions |
| [Design](DESIGN.md) | Form handling, broker protocol, and test design |
| [Threat model](THREAT-MODEL.md) | Trust boundaries, permissions, and fill guards |
| [Implementation status](IMPLEMENTATION-STATUS.md) | Current source and remaining work |
| [Open decisions](open-decisions.md) | Design and integration questions |
| [Sources](SOURCES.md) | Provenance, dependencies, and build details |
| [Native README](native/README.md) | Broker, adapters, and synthetic hosts |
| [Packaging README](packaging/README.md) | Build output and native manifest |
| [Tests README](tests/README.md) | Fixtures and test commands |
| [Knowledge catalog](knowledge.md) | Map of project sources |

## Layout

- [src/](src/) contains the extension and shared TypeScript components.
- [native/](native/) contains the Go broker, adapters, and native test hosts.
- [packaging/](packaging/) contains the extension assets and manifest template.
- [tests/](tests/) contains the synthetic corpus and browser suite.

## Build and test

From the repository root:

```bash
npm ci
npm run build
npm run typecheck
npm run typecheck:tests
npm run test:unit
```

Run `npm run test:browser` after you set up the browser and native test
binaries. See the [test setup](tests/README.md#run-the-tests).

From `native/`:

```bash
go test ./...
go build ./cmd/...
```
