# Native broker increment

This directory implements the host-owned approval and release boundary for
the [combined Chrome plan](../PLAN-chrome-combined.md). It is an implementation
increment, not a production service. It includes real command adapters and a
separate interactive host that uses real dialogs with synthetic credentials.
The coordinator has loaded a temporary Internet Chrome prototype on HPE; its
synthetic approval, fill, and multiple-match chooser evidence is recorded in
the [implementation status](../IMPLEMENTATION-STATUS.md). No real vault or
deployed PIN was used or changed by this test-host work.

The wire contract is [src/contracts/broker.ts](../src/contracts/broker.ts).
Chrome sends bounded UTF-8 JSON with the standard four-byte little-endian length
prefix on Linux. Request types are association, status, lock, unlock, approval,
release and cancellation. Requests contain no PIN, executable path, shell
command, host socket, room claim, approval boolean or credential value.
Unknown fields, duplicate keys, missing required fields, invalid roles and
messages above 64,000 bytes fail before host operations. A malformed transport
message ends the connection. Errors are fixed codes; input and secret values
are not included in diagnostics.

**Current operator ruling, 2026-09-05:** Passsman uses a separate six-digit
vault PIN. The first explicit request after desktop unlock places that PIN in
the same host-owned ALLOW/DENY dialog. Later requests still need approval but
reuse vault authorization until desktop lock, explicit vault lock, PIN
replacement, or backend invalidation. There is no idle PIN timeout. This
prototype ruling supersedes the shared desktop-PIN assumption here; it does not
change deployed secrets, generated schemas, or the existing ADR texts.

## Host ownership

`Broker` starts desktop-locked and vault-locked. `Backend` owns the transitional
pre-generated per-user credential source, metadata lookup, extraction and backend
lock. `PINAuthority` identifies the separate vault PIN version; `PINVerifier`
checks the host-entered bytes through the configured vault-only authority.
`Approver` receives only candidate metadata and the value-free plan. It must
show the recipient origin, operation and selected account in host UI and return
the account explicitly selected with **ALLOW**, for one operation. A denied prompt performs
zero credential extraction. `FirstRequestUI` combines the first request's
operation/origins and six-digit vault PIN in one dialog. It also shows explicit
authentication flow and purpose for generation/capture.

`VaultPIN` invokes the separate host-configured `vaultPinHelper` with fixed
`verify` and optional account arguments. Six PIN digits enter only on standard
input. The separate `vaultPinStore` is used only for root-owned file metadata;
its atomic replacement invalidates authorization. Both must be supplied by the
host integration; the source creates neither a verifier nor a credential. The
old `pinHelper`/`pinStore` configuration fields are rejected. `hp-elite-pin` and
`screen-unlock-pin` are explicitly rejected as this adapter's authority.
`HelperPIN` and `HostUI.PromptPIN` remain historical adapter-test code and are
unused by the current host composition. No real PIN or verifier was read.

The broker allows one PIN prompt at a time and applies an escalating delay after
each failed attempt, shared across its connections. A successful PIN check resets
the counter. The delay starts at one second and doubles to a maximum of 1,024
seconds. The host must supply `FileAttempts` in a private persistent directory;
the counter and next allowed time are written atomically after **ALLOW** and
immediately before each verification attempt. **DENY** does not consume a PIN
attempt or increase the delay. An unreadable or unwritable counter fails closed. Broker restart keeps
the delay. `MemoryAttempts` is explicitly selected only by disposable fixtures.
Both room endpoints must use the same broker instance and counter. Final
user-surface vault PIN provisioning/change/reset tests remain integration work;
source tests do not prove an installed six-digit PIN security boundary.

The vault PIN session has no timer expiry; unlocked state reports
`expiresAt: null`. `RunExpiry` observes PIN replacement and backend agreement
once per second. Individual fill grants keep their short expiry. Host-only
`DesktopLocked` invalidates pending operations and locks the backend;
`DesktopUnlocked` starts a new vault-locked period. Neither method can be
invoked by browser messages. Explicit `native-lock` also locks without a PIN.
Standalone `native-unlock` is disabled for host/browser use; only explicitly
marked historical unit fixtures retain it. Lock cancels in-flight commands and
suppresses any result that nevertheless finishes later.

`RBWBackend` uses `rbw unlocked`, metadata-only `rbw list --raw`, and
`rbw get --field=username|password -- <exact item UUID>`. It does not query by
entry name, use substring origin matching, call sync, create an account, or rotate
a secret. The encrypted cache's file identity and item metadata invalidate a
selected revision after a local update. Extraction checks backend lock before
each command and cancels subprocesses when the broker locks. Only the command's
one terminal newline is removed; saved whitespace and embedded newlines remain.
The subprocess environment is explicitly filtered and stderr is discarded.

The pre-generated account and its host-only rbw pinentry provider must already
be configured. The adapter's unlock runs `rbw unlock` after the separate vault PIN
verifier succeeds. It does not invent another master-secret store or mutate rbw
configuration. A missing provider is an integration failure, not permission to
ask the browser for a master password. Production OTP extraction remains
unsupported until an approved OTP provider is supplied; `rbw code` and
`get --field=totp` would generate a TOTP, which is a separate policy scope.

`HostUI` uses a configured host-side Zenity executable for the masked PIN field
inside the first approval dialog and for account selection. It shows workspace, page origin,
recipient origin, operation and overwrite behavior. **ALLOW** selects one
account; **DENY** returns no grant. Both origins are shown for a cross-origin
frame, with explicit embedding text. Metadata cannot be listed until rbw unlock:
after the combined dialog, one exact matching account is selected automatically;
multiple matches require a separate **SELECT ACCOUNT** chooser with no repeated
PIN or ALLOW decision. That extra chooser is a current UI limitation.
The interactive host now exercises this exact UI with real Zenity windows on
an isolated X11 display. Those checks cover the combined first PIN/decision,
later approval without PIN and manual Lock reset. Real outer-compositor
acceptance remains separate; see the current status for the coordinator's
evidence rather than treating subprocess or X11 proof as Wayland proof.

## One release, one document

The host authenticates the connection before creating a `Session`. Its room,
extension installation and profile are host configuration, not request fields.
Only Internet and Developer principals are admitted. All operations belong to
that connection; reconnect and browser worker restart require new association
and approval. New profiles and private contexts cannot reuse another grant.

The host accepts only canonical HTTP(S) origins and matches the exact recipient
origin against item metadata. It does not share scope by hostname suffix or
ignore a port or HTTP downgrade. A distinct embedding origin also requires the
host approval adapter to return explicit embedding approval. The Chrome adapter
must still derive both origins and tab/frame/document context from browser
sender metadata; the native process cannot independently inspect Chrome's DOM.

Approval stores the exact plan, assignment handles, document identity, group
revision, navigation epoch, context and selected item revision. An opaque random
grant token identifies this stored record. The token is a capability identifier,
not a UUID. The broker reserves the operation ID before the approval prompt, and
atomically moves its reservation to `consuming` before extraction. It validates
the selected metadata before and after the read. Replay, cancellation, stale
context, expiry, backend failure or changed access never rearm the operation.

Only requested source values are returned, indexed by approved handle. For
segmented OTP, all assignments must be ordered OTP slots and the code must have
exactly that number of digits; leading zeroes survive. Generated-password plans
use the separate `native-flow` preparation, generation, capture and decision
path with encrypted pending storage. The production host still needs its real
generation/write adapters; the synthetic hosts connect the complete flow.

A successful native release consumes the host record. Its returned `FillGrant`
is a `reserved` projection for the recipient's single browser delivery. The
Chrome delivery registry must consume that projection independently and the
filler must revalidate the live target before each write. The projection cannot
reopen the consumed native record. No component claims an atomic DOM transaction
or guaranteed string zeroization.

## Narrow socket and native shim

`ServeUnix` accepts a socket created by trusted host packaging. Linux peer
authentication checks `SO_PEERCRED`, the exact bridge executable and a configured
cgroup-v2 room boundary. Matching a cgroup descendant requires a path separator;
an Internet-like sibling name does not match. A shared user ID alone does not
authorize a room. The listener does not install units or relax filesystem
permissions. `RelayNative` copies bounded frames between browser and host and has
no vault or PIN dependency.

`cmd/passsman-bridge` is the installable room-side relay. It reads only
`/etc/passsman/native-bridge.json`, requires a root-owned configuration and
directory without group/other write permission, rejects a final symlink, checks
Chrome's exact extension-origin argument and connects only to the configured
Unix socket. It verifies the host socket peer's user ID. The configuration fields
are `extensionOrigin`, `socketPath` and `hostUid`; they contain no secrets.
Packaging must supply the protected file and the matching native manifest.

`cmd/passsman-host` is the real composition, with no fixture fallback. It consumes
one inherited systemd Unix listener and `/etc/passsman/host.json`, validates its
root-owned configuration, acquires one exclusive broker lock beside the attempt
counter, clears any inherited rbw unlock, and runs the PIN/approval/backend
adapters. The declared fields are `extensionOrigin`, `account`, `vaultPinHelper`,
`vaultPinStore`, `rbw`, `rbwCache`, `zenity`, `attemptsPath`, and `peers`. Each peer has
`uid`, `cgroup`, `executable`, and `principal` (`room`, `extensionOrigin`,
`profile`). The service and room socket mounts are deliberately not installed by
these sources. Run the broker in the intended host environment and configure
the pre-generated account before any deployment acceptance. The separate vault
verifier and trusted desktop event connection are not installed. This composition
remains desktop-locked until that host integration calls the trusted methods;
there is no browser assertion or state-file fallback that bypasses this gap.

`passsman-host.socket.in` and `passsman-host.service.in` are uninstalled host
user-service templates. Packaging substitutes the absolute host binary, supplies
the root-owned configuration, prepares the persistent private attempt directory,
and binds the narrow socket into Internet and Developer only. The eventual
separate verifier's privilege requirements must be reflected in that service.
No unit has been copied into a live system or started by this work.

The socket manifest, mount exposure, immutable bridge launcher, expected
extension ID, protected profile configuration and host UI wiring remain the
installation work's responsibility. Chrome's manifest `allowed_origins` check
and native launch origin must agree. The native messaging allowlist is a browser
enforcement boundary, not proof that a malicious local process cannot invoke an
installed executable. The host room check and explicit host approval remain
necessary. Production room/namespace isolation has not been proven by the pure
peer-policy tests.

## Disposable native test hosts

All three test hosts use the same synthetic account and framed protocol.
The executable selects the mode; the browser cannot request a different mode.
They do not call rbw or load a real vault/PIN store.

| Executable | Approval behavior | Intended proof |
| --- | --- | --- |
| `passsman-fixture-host` | Explicit test allow/deny settings | Deterministic protocol and denial cases |
| `passsman-e2e-shim` | Always YES for valid synthetic requests | Unattended end-to-end flow checks |
| `passsman-interactive-host` | Real `HostUI` Zenity dialogs and synthetic PIN verification | Actual host UI and temporary room-bridge prototype checks |

`cmd/passsman-fixture-host` is a separate synthetic test binary. It has no real
vault, PIN store, service installer or fallback connection. It accepts only a
loopback fixture origin and requires all of these host launcher settings:

```text
PASSSMAN_FIXTURE_MODE=synthetic-only
PASSSMAN_FIXTURE_EXTENSION_ORIGIN=chrome-extension://<exact test extension ID>/
PASSSMAN_FIXTURE_ORIGIN=http://127.0.0.1:<fixture port>
PASSSMAN_FIXTURE_ROOM=internet
PASSSMAN_FIXTURE_UNLOCK=allow
PASSSMAN_FIXTURE_APPROVAL=allow
```

For the interactive host demonstration only, `PASSSMAN_FIXTURE_MULTIPLE_MATCHES=allow`
adds a second synthetic account so the host-owned account chooser is exercised.
It is disposable test data and has no production-vault meaning.

`developer` is the other accepted room. `PASSSMAN_FIXTURE_EMBEDDING=allow`
enables explicit cross-origin fixture approval. Missing unlock or approval
settings deny the operation. Chrome's argv extension origin must exactly match
the configured origin. Never package this binary as the normal native host.

`cmd/passsman-e2e-shim` is the separate **always-YES** end-to-end host. It uses
the same synthetic account and real framed protocol through
`internal/fixturehost`. It automatically approves valid vault unlock, account
selection, generation/capture and final save/update decisions even when
`PASSSMAN_FIXTURE_UNLOCK`, `PASSSMAN_FIXTURE_APPROVAL`,
`PASSSMAN_FIXTURE_CONFIRM` and `PASSSMAN_FIXTURE_EMBEDDING` are absent or `deny`.
The ordinary fixture host retains those explicit allow/deny controls.

The shim requires `PASSSMAN_FIXTURE_MODE=synthetic-only`, the same exact
extension/origin/room settings above, and `PASSSMAN_FIXTURE_TMPDIR` naming an
existing absolute disposable directory. It starts vault-locked in a synthetic
unlocked desktop period; the first approval request receives a combined automatic
YES and synthetic vault PIN verification. `native-unlock` is rejected. Internet
and Developer are accepted; Corporate and
Research are rejected. Invalid requests, stale grants and non-loopback fixture
configuration still fail. It never calls rbw, reads a PIN store, accesses a real
vault or changes the production host configuration.

Each shim connection creates its own encrypted pending directory and random
synthetic-state key, then removes the directory on normal shutdown. The account
starts with `synthetic-user`, `synthetic-password-no-account` and OTP `012345`.
Generation uses synthetic words; save/update changes only that connection's
memory account. Tests can read the saved value back through a fresh approved
login in the same connection. Captured values come only from selected fixture
controls and must themselves be synthetic test input.

`events.json` in each `passsman-synthetic-pending-*` directory starts with
`pinPrompts: 0` and `approvals: 0` before association. Atomic updates count the
combined first dialog and subsequent approvals without recording values. A
first request increments both; later requests increment only approvals. Explicit
vault lock makes the next request increment both again. The configured fixture
accepts `PASSSMAN_FIXTURE_APPROVAL_AFTER_FIRST=deny` for a later-denial test;
the always-YES shim ignores that control. Desktop relock and trusted unlock
transitions have direct Go tests; the fixture does not simulate real compositor
events through browser messages.

For a deterministic duplicate-decision browser test only, set
`PASSSMAN_E2E_CONFIRM_DELAY_MS` to an integer from `0` to `2000`. A nonzero value
makes the shim create `confirmation-started` inside its
`passsman-synthetic-pending-*` directory immediately before the cancellable
confirmation delay. The marker contains only a fixed synthetic status line.
The ordinary fixture host ignores this setting. The native browser launcher must
select the shim executable explicitly; production packaging must not select it.

### Interactive host and authenticated room socket

`cmd/passsman-interactive-host` uses the same `HostUI` as the production host.
Its first credential request opens one masked vault-PIN field with ALLOW/DENY.
Later requests keep ALLOW/DENY without PIN; manual Lock resets authorization.
The verifier accepts only the known synthetic test PIN defined in
`internal/fixturehost/interactive.go`; no real PIN is loaded. The interactive
mode ignores the fixture's automatic allow/deny switches and does not replace
the always-YES shim. Generation, capture and save/update remain synthetic.

The launcher must supply the same `synthetic-only`, exact extension origin,
loopback fixture origin, allowed room and temporary-directory settings above,
plus `PASSSMAN_INTERACTIVE_ZENITY` naming an absolute executable. The optional
host-controlled `GDK_BACKEND` is restricted to `x11` or `wayland`. Display
selection never comes from a browser message.

With the exact extension-origin argument, it serves one native connection and
starts a synthetic desktop-unlocked interval. With explicit **`--listen`**, it
instead runs on the outer host and accepts authenticated room bridges:

| Host launcher setting | Meaning |
| --- | --- |
| `PASSSMAN_INTERACTIVE_SOCKET` | Absolute socket path in an existing owner-only `0700` directory; socket mode is `0600` |
| `PASSSMAN_INTERACTIVE_BRIDGE` | Exact absolute bridge executable expected by peer authentication |
| `PASSSMAN_INTERACTIVE_PEER_UID` | Expected numeric peer UID |
| `PASSSMAN_INTERACTIVE_PEER_CGROUP` | Exact room cgroup boundary, never `/` |
| `XDG_RUNTIME_DIR` | Outer host session's existing owner-only `0700` runtime directory |

The listener rejects execution inside a systemd container. `ServeUnix` checks
peer credentials, executable and cgroup before association. Its principal uses
the launcher-selected room and exact extension origin. Browser messages cannot
choose paths, peer identity, listener mode or desktop state.

The host observer treats either `hp-elite-lock.client` or
`hp-elite-lock.supervisor` in that runtime directory as locked, including stale
or malformed records. An invalid directory or read error also means locked.
Only the absence of both records admits an unlocked interval. It polls changes
every 100 milliseconds; the synthetic backend also rechecks the current lock
state at approval, unlock, metadata, extraction and write boundaries. Desktop
lock cancels pending work; the next request after unlock requires the PIN
again. This source connection is specific to the temporary interactive host;
the production host still needs its own installed desktop integration.

The process owns its synthetic account, encrypted pending directory and random
test key until exit. Normal shutdown removes that directory and closes the
listener. This is temporary prototype state, not persistent production recovery.

The optional real-dialog browser suite requires `PASSSMAN_INTERACTIVE_UI_TESTS=1`,
an isolated X11 `DISPLAY`, `GDK_BACKEND=x11`, and the configured Zenity binary.
It drives real windows through the packaged extension. Real desktop lock,
Wayland focus and the live Internet profile remain distinct acceptance surfaces.

Build and test only on the authorized HPE workbench:

```text
gofmt -w *.go internal/fixturehost/*.go cmd/passsman-fixture-host/*.go cmd/passsman-e2e-shim/*.go cmd/passsman-bridge/*.go cmd/passsman-host/*.go
go test -race ./...
go build -o ../build/passsman-fixture-host ./cmd/passsman-fixture-host
go build -o ../build/passsman-e2e-shim ./cmd/passsman-e2e-shim
go build -o ../build/passsman-interactive-host ./cmd/passsman-interactive-host
go build -o ../build/passsman-bridge ./cmd/passsman-bridge
go build -o ../build/passsman-host ./cmd/passsman-host
```

Focused tests cover exact-origin authorization, explicit embedding approval,
zero extraction after denial, concurrent replay, PIN/store and lock lifecycle,
changed item access, native framing/validation, disconnect and segmented OTP.
Browser acceptance and live PIN integration remain distinct evidence.

Binding records remain read-only: PROVISIONER-006 owns transitional vault
custody; HP-ELITE-007 owns the desktop PIN and lock; SERVER-026 owns generation.
The latest explicit operator ruling above separates the prototype vault PIN
from the desktop PIN. This increment does not change generated secrets or settle
durable administrator access to personal vaults.

## Command-interface evidence

The extension research was retained as input and was not repeated. On
2026-09-05, Exa extraction of the upstream
[rbw command entry point](https://raw.githubusercontent.com/doy/rbw/master/src/bin/rbw/main.rs)
and [command implementations](https://raw.githubusercontent.com/doy/rbw/master/src/bin/rbw/commands.rs)
was used to verify the real adapter's command contract. These were moving-source
views, not a pinned installed version or a live-vault test. `list --raw` uses
the metadata-only `DecryptedListCipher`; `get --field` still makes rbw decrypt the
selected entry internally, but exposes only the requested field to the broker.
Both list and get can invoke rbw's unlock path, so a pre-check alone is not an
atomic backend lock: the broker retains its own revocable gate, cancels active
commands and rechecks before releasing values. `get` accepts an item UUID but
upstream can fall back to name matching if that ID disappears; metadata/cache
revision checks therefore remain required before and after extraction.
No upstream implementation source was copied into this directory.
