# Passman native broker

This directory contains the Go broker, command adapters, native wire protocol,
and synthetic test hosts. See the [design](../DESIGN.md) for the Dux approval
path. See [implementation status](../IMPLEMENTATION-STATUS.md) for the gap
between that design and the current code.

## Current native protocol

The [Go protocol](protocol.go) and [TypeScript contract](../src/contracts/broker.ts)
define bounded UTF-8 JSON with a four-byte little-endian length prefix on
Linux. The maximum frame is 64,000 bytes. The broker validates required fields,
rejects duplicate keys and unknown fields, and closes the connection on
malformed frames. Errors use fixed codes. Requests cannot carry a PIN,
a command, a socket path, an approval flag, or credential values.

The current protocol supports association, status, lock, approval, release,
and cancellation. The host rejects standalone browser unlock. A second
protocol supports synthetic generation and capture tests. The target still
needs a name-list request and an approval request with a selection ID.

Approval binds the plan to the session, origin, document, field handles and
item revision. The broker reserves the operation before prompting. It consumes
the grant before it reads any values. It checks state and item metadata again
before release. The worker delivers once to the prepared document. A distinct
embedding origin requires explicit approval for both origins and proof of
frame exposure on the browser side. A new connection requires association and
fresh approval.

## Current host adapters

### rbw adapter

[`RBWBackend`](rbw.go) needs a configured `rbw` account and its pinentry.
It lists metadata with `rbw list --raw`. It requests each approved field with
`rbw get --field=username` or `rbw get --field=password` and passes the exact
item UUID after `--`. It matches an exact canonical HTTP(S) origin.
The adapter checks the cache revision and lock state. It filters the
subprocess environment and preserves saved whitespace in returned fields.

The adapter checks `rbw unlocked` before reads. The upstream list and get
commands can invoke an unlock path. The broker also keeps a revocable gate,
cancels active calls, and checks state before release. An upstream get can
fall back to name matching if the UUID disappears. Keep the item and cache
revision checks around the read. The command paths are documented in the
[upstream command implementation](https://github.com/doy/rbw/blob/master/src/bin/rbw/commands.rs).

The current adapter builds the host label from `rbw list --raw` as name plus
`(user)`. The target Chrome list shows only `.name` from `rbw get --raw <id>`,
filtered with `jq .name`. The target Dux
unlock action runs `rbw unlock` and lets `rbw` show its own dialog.

### PIN and approval

[`VaultPIN`](pin.go) calls the configured vault verifier with a fixed
`verify` action and optional account argument. It sends six PIN digits on
standard input. It reads verifier file metadata to detect changes. The
verifier creation, change, and reset process is still open.

[`FileAttempts`](attempts.go) stores the attempt count and next allowed time
atomically in a private directory. The current retry delay starts at one
second and doubles up to 1,024 seconds. The broker persists the attempt before
verification. Denial does not spend a PIN attempt. An error reading or writing
the counter blocks verification. Success clears the counter.

The current [Zenity `HostUI`](ui.go) combines the first PIN entry and
approval. It lists vault matches after unlock and asks for an account if
several match. Later requests still need approval. The current lock lifecycle
belongs to this prototype. Dux replaces the dialogs, and the target expires
PIN authorization on the `logind` sleep signal or broker restart. See the
[vault states and PIN ADR](../docs/adr/vault-states-and-pin.md).

### Prototype transport

The current room bridge (`passsman-bridge`) relays framed messages to a
Unix listener. The current room socket uses a peer policy that checks
`SO_PEERCRED`, the exact executable, and a configured cgroup boundary.
The relay checks the Chrome launch origin and the socket peer UID.
Dux approval will use a separate local protocol. The target replaces
this room bridge and socket.

The current relay loads `/etc/passsman/native-bridge.json` with
`extensionOrigin`, `socketPath`, and `hostUid`. The current
[`passsman-host`](cmd/passsman-host/main.go) loads `/etc/passsman/host.json`
and accepts one systemd listener. See [`HostConfig`](host.go) for the fields.
Both loaders require protected host configuration. The real host uses a
single broker lock beside the attempt counter. It clears inherited `rbw`
unlock at startup and remains desktop-locked without a trusted session
adapter. The socket and service templates describe this code path.

## Synthetic native hosts

| Executable | Use |
| --- | --- |
| `passsman-fixture-host` | Configurable allow and deny decisions. |
| `passsman-e2e-shim` | Automatic approval of valid synthetic requests. |
| `passsman-interactive-host` | Real Zenity dialogs with synthetic accounts and PIN. |

Use only disposable browser profiles and fixture values with these binaries.
They do not call `rbw` or load a real PIN store. See the
[browser test setup](../tests/README.md#run-the-tests) for build commands.

The launchers use `PASSSMAN_FIXTURE_MODE=synthetic-only`, an exact
`PASSSMAN_FIXTURE_EXTENSION_ORIGIN`, an HTTP loopback
`PASSSMAN_FIXTURE_ORIGIN`, and the literal test setting
`PASSSMAN_FIXTURE_ROOM=internet`. The configurable host uses
`PASSSMAN_FIXTURE_UNLOCK` and `PASSSMAN_FIXTURE_APPROVAL` to allow or deny.
Set `PASSSMAN_FIXTURE_EMBEDDING=allow` only for fixture embedding approval.
The shim and interactive host need an existing absolute
`PASSSMAN_FIXTURE_TMPDIR`. Synthetic state is local to the fixture. The event
log records counts of PIN prompts and approvals. It contains no values.

The interactive host needs `PASSSMAN_INTERACTIVE_ZENITY` set to an absolute
executable. Use `PASSSMAN_FIXTURE_MULTIPLE_MATCHES=allow` to test a second
account. The exact extension-origin argument selects native stdio. Explicit
`--listen` selects the current prototype room socket. The launcher supplies
`PASSSMAN_INTERACTIVE_SOCKET`, `PASSSMAN_INTERACTIVE_BRIDGE`,
`PASSSMAN_INTERACTIVE_PEER_UID`, and `PASSSMAN_INTERACTIVE_PEER_CGROUP`.
The socket parent and `XDG_RUNTIME_DIR` must be private directories owned
by the effective user. The fixture treats a lock record or invalid runtime
directory as locked. The target removes this desktop-lock watcher and
replaces the socket path described above.

## Native checks

Run these commands from `native/`:

```bash
go test ./...
go test -race ./...
go build ./cmd/...
```

Go tests cover framing, origin authorization, denial, concurrent replay,
item revision changes, attempt persistence, and lock transitions. Live Dux
approval, PIN provisioning, and the target sleep watch need separate checks.
