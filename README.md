# Passman

Passman is designed to fill saved logins in Google Chrome on the desktop.
The Chrome extension finds login forms. A Go broker owns vault access.
Dux Shell asks the user to approve each fill.

The broker is a systemd user service. It has two local sockets under
`$XDG_RUNTIME_DIR/passman/`: `native.sock` for Chrome and `dux.sock` for Dux
Shell. Chrome starts only a small relay, `passsman-bridge`. The relay checks the
extension origin and copies messages to `native.sock`. It holds no vault data.

Version 1 is fill only. Generation and save, save or update of typed
credentials, filling a one-time code into a page field, and passkeys are out of
scope. After a fill of an item with TOTP, the broker copies the current code to
the clipboard through Dux Shell. Dux Shell also
gets a read-only vault explorer. See the
[vault explorer ADR](docs/adr/vault-explorer.md).

The broker side of this design is in the code. The Dux Shell plugin is not
written yet. Without it, every fill ends with the message "Passman approval
is not available". See [implementation status](IMPLEMENTATION-STATUS.md) for
what the code supports today.

## Fill a login

1. Click the button in the field or on the Chrome toolbar. Both show the
   same list of names. A name is the `.name` of an item in `rbw list --raw`.
   An item matches when one of its saved URIs matches the page URL by the
   Bitwarden match type of that URI: Base domain, Host, Starts with, Exact,
   Regular expression, or Never. A saved URI with no match type uses the
   default, Base domain. Only `http` and `https` URIs can match. For Base domain and Host, the scheme
   must be the same, or the saved URI is `http` and the page is `https`. A saved
   `https` URI never matches an `http` page. Chrome sends
   the frame URL without the `#fragment`. The broker uses it for that one
   lookup and never logs or keeps it.
2. Pick an identity. The extension sends its ID and the frame URL to the
   broker. The broker approves only an ID that matches that URL. The form
   stays unchanged.
3. The broker asks Dux Shell to open a popup below the Passman icon. The popup
   shows the item name and the site. When the item has TOTP, it also says "The
   one-time code goes to the clipboard." If the icon is yellow, enter
   the separate six-digit vault PIN.
4. Check the site and name. Approve or deny. Each fill needs approval,
   even if there is only one match.
5. After approval, the broker reads the login values with `rbw`. The extension
   fills the selected form once and leaves submission to you.
6. When the item has TOTP and the extension reports that the password field
   was written, the broker runs `rbw code` and sends only the current code to
   Dux Shell. Dux copies it to the clipboard and clears it after the
   `clipboardClear` time of the plugin. Chrome never gets the code, and no
   page field is filled with it. If the code cannot be read or copied, the
   broker writes one line to its log and Dux shows "One-time code not copied."

## Ask Jev

When the rules find no sign-in form, or find one with no username field, the toolbar
popup shows **Ask Jev** for that frame. A click sends the names and labels of the
input fields of that frame (at most 32) to the broker, which asks Jev (TypeSafe) over
HTTPS. No field value, no address and no site name is sent. The popup shows "Jev:
field N = username, field M = password", and the page marks both fields. Then pick a
login as usual. The Dux popup says "Field roles from Jev." After a complete fill the
roles are saved as a field mapping in the broker state directory, and Jev is not asked
again for that page. Errors show "Jev not available" or "Jev found no login fields".
See the [ADR](docs/adr/ask-jev.md) and the [threat model](THREAT-MODEL.md).

## Vault icon

| Color | State | Click |
| --- | --- | --- |
| Red | `rbw unlocked` returns a non-zero code. | Run `rbw unlock`. `rbw` shows its own dialog. |
| Yellow | `rbw` is unlocked. The broker still needs the vault PIN. | Open the popup. |
| Green | `rbw` is unlocked. The broker has accepted the vault PIN. | Open the popup. |

When the icon is red, the Chrome list directs you to the Passman icon in
the Dux bar. The broker never runs `rbw lock` or `rbw unlock`.

The broker keeps the PIN state in memory only. PIN authorization expires on
suspend, hibernate, or broker service restart. The broker holds a `logind`
delay inhibitor lock to see suspend in time. It refuses PIN approval until it
holds that lock.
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

Run `npm run test:browser` after you set up the browser and the native test
hosts. See the [test setup](tests/README.md#run-the-tests).

From `native/`:

```bash
go test ./...
go build ./cmd/...
```
