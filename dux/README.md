# Passman Dux plugin

This directory holds the Passman plugin for the Dux bar (DMS fork, version
2.1.2 or newer). The plugin shows the vault icon in the bar. It shows the fill
approval. It shows the vault explorer. Dux is a user interface only. The broker
owns the vault, the prompt and the sensitive clipboard copies. The plugin
never runs `rbw get` and never runs `rbw unlocked`. It runs only `rbw unlock`,
when the user clicks the red icon, `rbw lock` for the Lock action, and `wl-copy`
for a plain copy.

The plugin needs no build step. Dux Shell loads the QML and JavaScript files.
See [Tests](#tests) and [Nix packaging](#nix-packaging).

This text uses ASD-STE100 style: short sentences, active voice, one idea in
each sentence.

## Files

| File | Purpose |
| --- | --- |
| `plugin.json` | The plugin manifest. Version equals the product version in `extension/packaging/manifest.json`. Type `composite` (`daemon` and `dankbar-widget`). |
| `PassmanProtocol.js` | Pure functions. They parse broker lines and build Dux lines. They hold the fixed text tables and the filter. No QML. |
| `PassmanService.qml` | All state and all side effects. It owns the socket, the vault state, the prompt, the explorer, the clipboard and the settings push. |
| `PassmanDaemon.qml` | It owns one `PassmanService`. It gives the state and the functions to the widget. |
| `PassmanWidget.qml` | The bar pill and the popout shell. It shows the header, the notice strip and the current screen. |
| `PassmanSettings.qml` | One setting: `clipboardClear`. The values are never, 10, 20, 30, 60, 120 and 300 seconds. The default is 30 seconds. |
| `components/PanelHeader.qml` | The title, the status line, the item count and the close button. |
| `components/StatusNotice.qml` | The notice strip. It fades in and out. The levels are info and error. |
| `components/ItemRow.qml` | One row of the explorer list. |
| `components/DetailField.qml` | One row of the detail screen. It has a Copy button and, for secrets, a Reveal button and a text mode. |
| `screens/ApproveScreen.qml` | The fill approval. |
| `screens/ExplorerScreen.qml` | The vault list with the search field and the site chip. |
| `screens/DetailScreen.qml` | One item with all its fields. |
| `screens/StatusScreen.qml` | The not-connected, version-mismatch and vault-locked views. |

## Protocol

The plugin speaks the `passman-dux/6` protocol on
`$XDG_RUNTIME_DIR/passman/dux.sock`. The connection rules, the message tables,
the size limits and the strict parse are in the
[Dux socket section of the broker README](../broker/README.md#dux-socket-passman-dux6).
The file `PassmanProtocol.js` implements the Dux side.

Dux connects. The broker sends `hello`. Dux sends `hello` with
`clipboardClear`. The broker sends `vault`. The broker sends `prompt`,
`prompt-result`, `notice`, `explorer-items`, `copied` and `explorer-error` when
they occur. Dux sends `answer`, `refresh`, `lock`, `explorer-open`,
`explorer-close`, `item-details`, `password`, `field`, `copy` and `settings`.

The protocol version of the broker must be `passman-dux/6`. If the version does
not match, the plugin shows a grey icon. It waits 30 seconds before the next
try.

## Keys

One key dispatcher handles the keys. The Escape key goes back one level at a
time.

| Screen | Keys |
| --- | --- |
| Bar pill | A click on the red lock icon runs `rbw unlock`. Any other click opens the popout. |
| Panel header | The lock icon button runs the Lock action while the broker is connected and the vault is unlocked. |
| Any screen | Ctrl+L runs the Lock action. The PIN field and the search field leave Ctrl+L to the panel. |
| Approval | Enter approves. Escape denies. The digits go to the PIN field. |
| Explorer | Typing filters the list. Up and Down, PageUp and PageDown, Home and End move the selection. Enter opens the details. Ctrl+C copies the password of the selected login through the broker. Ctrl+U copies the username with a plain copy. Backspace in an empty search removes the site chip. Escape clears the search, then closes the popout. |
| Details | Up and Down move between the rows. Enter copies the row. R reveals or hides a secret row. Space or F2 enters the text mode. Escape or Backspace goes back. |

In the text mode the user selects the text by character. Ctrl+C copies the
selection. Escape leaves the text mode. A hidden secret cannot enter the text
mode.

A Sway key can run the IPC call `dms ipc call passman lock`. The same target
also has `toggle` to open or close the panel.

## Behavior

- The icon has one shape and one Theme color. A red lock means the vault is
  locked. A yellow key means the PIN is needed. A green `verified_user` means
  the PIN is given. A grey `link_off` means not connected or version mismatch.
- A prompt opens the popout on the approval screen. If the popout closes while
  a prompt waits, the plugin sends a deny answer.
- The Lock action sends `lock` to the broker if it is connected, closes the
  explorer and drops all item data at once, then runs `rbw lock`. When the
  process exits it sends `refresh`. A failed `rbw lock` shows the notice
  "Lock failed.". The broker sends the `locked` notice, shown as "Vault locked.".
- The explorer opens when the user opens the popout and the vault is unlocked.
  The plugin sends `explorer-close` when the popout closes.
- The plugin drops all item data and all revealed values on close, lock,
  disconnect and a new open. It drops revealed values on an item change and on
  back.
- When the popout is open, the plugin shows notices in the notice strip. When
  the popout is closed, the plugin shows the persistent notices with
  `ToastService`. A notice never opens the popout.
- The popout is about 480 wide. The height follows the content, up to about
  640, with scrolling inside.

## Tests

Run these commands from the repository root.

| Command | What it checks |
| --- | --- |
| `node dux/tests/protocol.test.cjs` | The parser, the builders, the filter, the text tables and the clear options. |
| `node dux/tests/structure.test.cjs` | The screens and the components do not use the Socket or the Process. Only `PassmanService.qml` does. |
| `~/.local/bin/nix-do nsu qt6.qtdeclarative dux/tests/qml/run.sh` | The offscreen QML keyboard and view tests. |

`qmllint` checks all the QML files:

```
~/.local/bin/nix-do nsu qt6.qtdeclarative qmllint dux/PassmanDaemon.qml
```

## Nix packaging

The flake in this repository packages this plugin as `dux-plugin`. See the
[flake](../flake.nix). The build replaces two command placeholders in
`PassmanService.qml`:

- The RBW command placeholder (see `PassmanService.qml`) becomes the full path to `rbw`.
- The wl-copy command placeholder (see `PassmanService.qml`) becomes the full path to `wl-copy`.

The plugin also needs `rbw` and `wl-copy` in the runtime path. The version in
[`packaging/manifest.json`](../extension/packaging/manifest.json) is the product version.
