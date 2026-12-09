# Passman live test

This folder holds the isolated live test of the three Passman parts together:
the Go broker, the Dux plugin and the Chrome extension. The test needs no
desktop session and no real vault.

The test starts these parts in user space:

- A headless Sway session with a private D-Bus session bus.
- The real broker, `passsman-host`, with socket activation.
- The real Dux shell with the Passman plugin in one bar.
- A fake `rbw` with a synthetic vault.
- A fake `logind` on a private system bus.
- Optionally Chromium with the packaged extension.

The broker and the relay read `/etc/passsman/*.json` and need root-owned
files. A user and mount namespace gives them that config without sudo. The
broker code and the plugin code do not change.

## What it needs

- Linux on x86_64 or aarch64.
- Nix with the `nixpkgs` flake. The scripts build the runtime packages.
- Go for the broker and the small Go tools.
- Node.js and npm for the extension, when the flake packages are absent.
- No desktop session, no GPU and no sudo.

## Parameters

The scripts read three environment variables.

| Name | Meaning | Default |
| --- | --- | --- |
| `T` | The work dir. All state, logs and shots go here. | `${XDG_CACHE_HOME:-$HOME/.cache}/passman-live` |
| `DUX_SHELL` | The Dux shell QML tree, or the Dux package. | Derived from `command -v dms`. The script stops with a clear message when neither is present. |
| `PASSMAN_SRC` | The Passman repository root. | The root of this repository. |

The scripts use the flake packages `.#broker`, `.#dux-plugin` and
`.#extension` when Nix can build them. If not, they build the broker with
`go build`, the plugin from `dux/`, and the extension with
`npm run build:extension`.

## Run

```bash
tests/live/bin/smoke.sh          # start, run the baseline checks, stop
tests/live/bin/start.sh          # start only, then drive it by hand
. "$T/env.sh"                    # isolated env for manual swaymsg, qs, wl-paste
tests/live/bin/stop.sh           # stop all, prove that no process is left
```

`T` is not known in a new shell. Set it first, for example
`export T="$HOME/.cache/passman-live"`, or read the line that `start.sh`
prints.

`start.sh` options: `--renderer auto|pixman`, `--dux dms|qs`,
`--logind fake|system`, `--clear N` (plugin `clipboardClear`),
`--keep-vault`, `--reset-pin`.

## Helpers

| Script | Use |
| --- | --- |
| `shot.sh NAME [GEOM]` | Screenshot to `T/shots/NAME.png`. Bar: `"1200,0 720x60"`. |
| `key.sh ARGS` | Send keys with `wtype`, for example `key.sh 000000`. See [Typing keys](#typing-keys). |
| `click.sh [move] X Y [button]` | Pointer click through `vptr`. |
| `ipc.sh ARGS` | Quickshell IPC, for example `ipc.sh call widget toggle passman`. |
| `dux-log.sh [N] [REGEX]` | Tail of `T/logs/dux.log`. |
| `prompt.sh [flags]` | Run one fill approval from the Chrome side. |
| `chrome.sh [URL]` | Start Chromium with the extension and the fixture pages. |
| `broker.sh start\|stop\|restart` | Control only the broker. |
| `fakebroker.sh VERSION` | Serve `dux.sock` with a version mismatch. |
| `fake-rbw` | The synthetic `rbw`. It also serves `_bump` and `_reseed`. |

`smoke.sh` checks the lock colors, the `rbw unlock` click, the explorer, a fill
approval with the PIN `000000`, the one-time code on the clipboard, and a clean
stop.

## Typing keys

`key.sh` sends keys with `wtype` through the headless Sway session.

```
key.sh 000000                     # type text
key.sh -k Return                  # a named key
key.sh -k Escape
key.sh -M ctrl -k l -m ctrl       # Ctrl+L (lock the vault)
key.sh -M ctrl -k a -m ctrl       # Ctrl+A (select all)
```

Two `wtype` quirks need the wrapper:

- A fresh `wtype` call often loses its first key while the compositor
  registers the new virtual keyboard. `key.sh` therefore types with
  `wtype -s 50 -P Shift_L -p Shift_L ...`: a 50 ms warm-up sleep (`-s` is in
  milliseconds and runs before the following options) plus a harmless Shift
  tap before the real keys.
- A bare `-k ctrl` presses and releases Ctrl before the next key, so the key
  arrives without the modifier. Write chords as `-M ctrl -k KEY -m ctrl` so
  Ctrl is held across the key.

To prove the wrapper on a live session, type the same text into a focused
field ten times, read it back (for example with `Ctrl+A`, `Ctrl+C` and
`wl-paste`), and check that every attempt is complete and that the Ctrl chords
work.

## Safety rules

- Every process runs with `HOME` and `XDG_RUNTIME_DIR` under `T`.
- Nothing outside `T` changes.
- `stop.sh` prints a proof that no process is left. It exits 1 if one is.
- The vault is synthetic. The fake `rbw` never calls the real `rbw`.
- Never point the test at a real `rbw`, a real vault or a real home folder.

## Known limits

- The fake `logind` replaces the real logind and polkit path.
- The fake `rbw` has no unlock dialog and no pinentry dialog.
- The headless output has no GPU, no multi-monitor and no fractional scale.
- The broker unit hardening is not applied.
- Dux runs without UPower, portals, PipeWire, bluez and GeoClue.
- Stage 2 uses Chromium, not Google Chrome.
