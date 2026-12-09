# Vault states, vault PIN and expiry

## Status

Accepted.

## Decision

The Passman icon in the Dux bar shows one of these states. Each state has its
own icon shape, not only its own color.

| Color | Meaning | Click |
|---|---|---|
| Red | `rbw unlocked` returns a non-zero code. | Runs `rbw unlock`. `rbw` shows its own graphical dialog. Then Dux asks the broker to check again. |
| Yellow | `rbw` is unlocked. The vault PIN is not given yet. | Opens the popup. |
| Green | `rbw` is unlocked and the vault PIN is given. | Opens the popup. |
| Grey | Dux has no connection to the broker, or the protocol versions do not match. | Opens the popup with the reason. |

- The broker checks `rbw unlocked` and uses only its return code. Zero means
  unlocked. It checks before each vault read, at least every 2 s while a
  Dux or extension session is connected, and when Dux asks. It pushes each
  change to Dux and to the extension sessions.
- Dux does not run `rbw unlocked`.
- The `rbw` lock timeout is outside the scope of Passman. `rbw` and its agent
  own it.
- The vault PIN is a separate six-digit PIN. It is not the desktop PIN and not
  the `rbw` master password.
- When the icon is yellow, the fill popup asks for the vault PIN together with
  the approval. A correct PIN turns the icon green.
- When the icon is green, each fill that releases a secret needs approval in
  the popup but no PIN. The one exception is the one-time code continuation
  of [host-owns-the-vault](host-owns-the-vault.md).
- A fill of public values only (username, e-mail, ID) needs no approval and
  no PIN, in any state.
- After the user answers, the popup shows the result: approved, denied,
  wrong PIN, or the time to wait while the attempt delay is active.
- **Lock.** The Dux panel has a Lock action (a header button, Ctrl+L in the
  panel, and the IPC call `passman lock`). It locks everything: Dux tells the
  broker to lock, then runs `rbw lock`. The broker expires the PIN
  authorization at once, cancels open prompts, grants, continuations and the
  explorer session, drops the match index, and pushes the new state. The
  icon turns red. The next fill needs `rbw unlock` and the vault PIN again.
- The PIN authorization expires on the Lock action, on suspend, hibernate
  or broker restart, and at no other time. The broker watches the `logind`
  sleep signal. A screen lock does not expire it.
- The broker holds a `logind` delay inhibitor lock, so the expiry runs
  before the sleep. When the bus fails or the `logind` owner changes, the
  broker expires the PIN authorization. It refuses PIN approval while it
  does not hold the lock.
- The broker checks the PIN against a stored verifier. It never stores the
  PIN. The verifier is a salted scrypt hash. Its file belongs to the user,
  has mode 0600 and is in a directory with mode 0700.
- The broker enforces a strict attempt limit. The limit state is on disk, so
  a restart does not reset it.
- There is no second factor.

## Why

- `rbw` already has a lock state and an unlock dialog. Passman does not copy
  them.
- The PIN is a second, short gate that is local to Passman. Short PINs are
  safe only with a strict attempt limit that survives restarts.
- Suspend and hibernate are the points where the laptop can leave the user's
  hands. A screen lock alone keeps the session, so the PIN stays valid.

## Consequences

- The PIN decision and the attempt limit live in the broker, not in Dux.
- Dux needs the broker's state to choose the icon. A 2 s check interval
  means the icon can show an `rbw` lock up to 2 s late. Every vault read
  checks again, so a late icon never permits a read.
- The user sets, changes or resets the PIN with `passsman-pin set`, which
  needs `rbw` unlocked. `passsman-pin verify` and `status` exist too (see the
  [broker README](../../broker/README.md#vault-pin-helper)). This method may
  still change. See [open decisions](../open-decisions.md).
