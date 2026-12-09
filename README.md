# Passman

Passman is designed to fill saved logins in Google Chrome on the desktop.
The Chrome extension finds login forms. A Go broker owns vault access.
Dux Shell asks the user to approve each fill.

The broker is a systemd user service. It has two local sockets under
`$XDG_RUNTIME_DIR/passman/`: `native.sock` for Chrome and `dux.sock` for Dux
Shell. Chrome starts only a small relay, `passsman-bridge`. The relay checks the
extension origin and copies messages to `native.sock`. It holds no vault data.

Version 1 is fill only. Generation and save, save or update of typed
credentials, and passkeys are out of scope. After a fill of an item with TOTP,
the broker copies the current code to the clipboard. On a one-time code page,
the toolbar list offers "Fill one-time code" for the matching items that have
TOTP. Dux Shell also has a read-only vault explorer. See the
[vault explorer ADR](docs/adr/vault-explorer.md).

The repository holds all three parts: the Chrome extension, the Go broker and
the Dux Shell plugin. See [implementation status](docs/implementation-status.md) for
what the code supports today.

## Languages: no Python

Do not use Python in this project. This rule covers the code, the tests, the
test harnesses, helper tools, local web servers and one-off commands. Use Go
(or `go run`) for tools, Bash for short scripts, TypeScript for the extension,
and QML with JavaScript for the Dux plugin.

## Fill a login

1. Click the Passman button on the Chrome toolbar. It shows the list of
   names. A name is the `.name` of an item in `rbw list --raw`.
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
   one-time code goes to the clipboard." If the icon is amber, enter
   the separate six-digit vault PIN.
4. Check the site and name. Approve or deny. Each fill needs approval,
   even if there is only one match.
5. After approval, the broker reads the login values with `rbw`. The extension
   fills the selected form once and leaves submission to you.
6. When the item has TOTP and the extension reports that the password field
   was written, the broker runs `rbw code`. The broker puts only the current
   code on the clipboard with `wl-copy`. It clears the code after the
   `clipboardClear` time that the Dux plugin sends. Dux shows a notice and
   never gets the code. Chrome does not get the code in this step. If the code
   cannot be read or copied, the broker writes one line to its log and Dux
   shows "One-time code not copied."

Two-step logins: some sites ask for the username first, then the password on
the next page. On the first page the toolbar list fills only the username. It
needs no Dux approval and no PIN, and the popup shows "Username filled." The
broker releases only the username, never a password or a one-time code. When
exactly one saved login matches and the field is empty, the extension fills
the username when the page loads. It does not do this in a private window, and
it never replaces a value. The password page then works as above and asks Dux
for approval.

## Fill a one-time code

On a one-time code page, the toolbar list shows "Fill one-time code — <name>"
for each matching item that has TOTP. The item of the last login fill in this
tab comes first. A pick runs the same approval path. The broker reads the code
with `rbw code` and sends it to the approved page. The extension never fills a
code on page load.

After an approved login fill of an item, one code fill of the same item in the
same tab needs no Dux popup for 120 s. This works one time, and only while the
PIN authorization stands. Dux then shows "One-time code filled for <name>".
See the [host ADR](docs/adr/host-owns-the-vault.md#one-time-code-fill).

## Ask Jev

When the rules find no sign-in form, or find one with no username field, the toolbar
popup shows **Ask Jev** for that frame. A click sends the names and labels of the
input fields of that frame (at most 32) to the broker, which asks Jev (TypeSafe) over
HTTPS. No field value, no address and no site name is sent. The popup shows "Jev:
field N = username, field M = password", and the page marks both fields. Then pick a
login as usual. The Dux popup says "Field roles from Jev." After a complete fill the
roles are saved as a field mapping in the broker state directory, and Jev is not asked
again for that page. Errors show "Jev not available" or "Jev found no login fields".
See the [ADR](docs/adr/ask-jev.md) and the [threat model](docs/threat-model.md).

## Vault icon

| Color | State | Click |
| --- | --- | --- |
| Red | `rbw unlocked` returns a non-zero code. | Run `rbw unlock`. `rbw` shows its own dialog. |
| Amber | `rbw` is unlocked. The broker still needs the vault PIN. | Open the popup. |
| Green | `rbw` is unlocked. The broker has accepted the vault PIN. | Open the popup. |
| Grey | Dux has no connection to the broker, or the protocol versions do not match. | Open the popup with the reason. |

The broker checks `rbw unlocked` and pushes the state to Dux and Chrome. Dux
and Chrome do not check `rbw` themselves. When the icon is red, the Chrome
list directs you to the Passman icon in the Dux bar. The broker never runs
`rbw lock` or `rbw unlock`.

The Dux panel has a Lock action: the lock icon in the header, Ctrl+L in the
panel, or `dms ipc call passman lock`. It tells the broker to expire the PIN and
drop state, then runs `rbw lock`. The icon turns red, and the next fill needs
`rbw unlock` and the vault PIN again.

The broker keeps the PIN state in memory only. PIN authorization expires on
suspend, hibernate, or broker service restart. The broker holds a `logind`
delay inhibitor lock to see suspend in time. It refuses PIN approval until it
holds that lock.
See the [vault states and PIN ADR](docs/adr/vault-states-and-pin.md).

## Documents

| Document | Use |
| --- | --- |
| [ADRs](docs/adr/README.md) | Accepted decisions |
| [Design](docs/design.md) | Form handling, broker protocol, and test design |
| [Threat model](docs/threat-model.md) | Trust boundaries, permissions, and fill guards |
| [Implementation status](docs/implementation-status.md) | Current source and remaining work |
| [Open decisions](docs/open-decisions.md) | Design and integration questions |
| [Sources](SOURCES.md) | Provenance, dependencies, and build details |
| [Extension README](extension/README.md) | Build, load, and test the extension |
| [Broker README](broker/README.md) | Broker, adapters, and synthetic hosts |
| [Packaging README](extension/packaging/README.md) | Build output and native manifest |
| [Tests README](extension/tests/README.md) | Fixtures and test commands |
| [Dux plugin](dux/README.md) | The Dux Shell plugin |
| [Knowledge catalog](knowledge.md) | Map of project sources |

## Layout

- [extension/](extension/) contains the Chrome extension and shared TypeScript
  components, the packaging assets, and the unit and browser test suites. See
  the [extension README](extension/README.md).
- [broker/](broker/) contains the Go broker, adapters, and the synthetic test
  hosts. See the [broker README](broker/README.md).
- [dux/](dux/) contains the Dux Shell plugin: the vault icon, the fill
  approval and the vault explorer.
- [docs/](docs/) contains the [design](docs/design.md), the
  [threat model](docs/threat-model.md), the
  [implementation status](docs/implementation-status.md), the
  [open decisions](docs/open-decisions.md), and the [ADRs](docs/adr/README.md).
- [tests/live/](tests/live/README.md) holds the isolated live test of the
  broker, the Dux plugin and the extension together.
- [research/](research/README.md) holds the external research input.

## Work of others

Passman uses the work of other projects. We thank their authors.

- **[dms-bitwarden-cli](https://github.com/coldi1337/dms-bitwarden-cli)**
  by coldi1337 (David Spencer), MIT license. The Dux plugin takes its view
  structure, look and keyboard model from revision `fae8cc8`: the panel
  header, the item rows, the detail fields, the status notice and the
  screens. Each derived file starts with a source comment. We did not take
  its `bw` command logic or its Rust helper. The license text and the file
  list are in [dux/THIRD-PARTY-NOTICES.md](dux/THIRD-PARTY-NOTICES.md).
- **[rbw](https://github.com/doy/rbw)** by Jesse Luehrs is the vault
  client. The broker reads the Bitwarden vault only through `rbw`. `rbw`
  and its agent own the login, the unlock dialog and the lock.
- **Dux Shell**, our fork of
  [DankMaterialShell](https://github.com/AvengeMedia/DankMaterialShell), and
  **[Quickshell](https://quickshell.org/)** run the Dux plugin. The plugin
  uses their widgets, theme and plugin API. It contains no copy of their
  code.
- **[Bitwarden](https://bitwarden.com/)** defines the URI match types that
  Passman follows. Passman is not a Bitwarden product.
- **Material Design Icons** (MDI) by Templarian and contributors,
  Apache-2.0, provide the shield, key, clock, account, refresh, close, notice,
  lock and robot glyphs that the extension bundles as SVG masks.
- **[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)** by the
  JetBrains Mono Project Authors, SIL Open Font License 1.1, is the bundled
  monospace font of the popup.
- **Other password managers.** The form and one-time code detection uses
  ideas from studies of Bitwarden clients, KeePassXC-Browser, Proton Pass,
  Passbolt, PassFF and Chromium autofill. We wrote our own code and word
  lists. We copied no code from these projects. The detector also reads the
  `data-form-type` attribute from Dashlane's open convention. The external
  research report is in [research/](research/README.md).
- **Libraries and tools.** The Go modules, the npm packages and their
  licenses are listed in [SOURCES.md](SOURCES.md).

Before you import more outside material, add a file, revision, license and
notice record to [SOURCES.md](SOURCES.md).

## Build and test

From [extension/](extension/):

```bash
npm ci
npm run build
npm run typecheck
npm run typecheck:tests
npm run test:unit
```

Run `npm run test:browser` after you set up the browser and the broker test
hosts. See the [test setup](extension/tests/README.md#run-the-tests).

From [broker/](broker/):

```bash
go test ./...
go build ./cmd/...
```

For the Dux plugin tests, see the [Dux README](dux/README.md#tests).

## Nix

The repository holds a [Nix flake](flake.nix) for NixOS hosts. The flake has one
input, `nixpkgs`. A host sets the input and the follows rule:

```nix
{
  inputs.passman.url = "path:/path/to/passman";
  inputs.passman.inputs.nixpkgs.follows = "nixpkgs";
}
```

The host imports `passman.nixosModules.default` and
`passman.homeManagerModules.default`. Then it sets both enables:

```nix
programs.passman = {
  enable = true;
  account = "alice";
  rbwCacheFile = "https%3A%2F%2Fvault.example.com:alice@example.com.json";
};
services.passman.enable = true;
```

`account` and `rbwCacheFile` have no default. `rbwCacheFile` is the file name
of the `rbw` cache in `~/.cache/rbw`.

`programs.passman` writes `/etc/passsman/*.json` and the Chrome native host
manifests. It also enables the Home Manager module for the account.
`services.passman` starts the broker user service and the two sockets. It also
copies the built extension into a real folder in the home,
`~/.local/share/passman/chrome-extension` (`services.passman.chromeExtensionDir`;
turn the copy off with `services.passman.chromeExtensionLink = false`). It is a
real folder, not a link into `/nix/store`, because Chrome saves the final
target of a link and would stay on that one build. Load the folder one time
with **Load unpacked** in `chrome://extensions`. Each rebuild replaces the files
in the same folder; click the reload icon of the extension to load the new
version. The ID stays the same.

The Dux plugin is the package `passman.packages.<system>.dux-plugin`. Point the
Dux plugin folder at it. The output folder is the plugin folder.

The extension is the package `passman.packages.<system>.extension`. The output
is the unpacked extension folder. The file `$out/extension-id` holds the stable
ID. The flake also exposes the ID as `passman.lib.extensionId`.
