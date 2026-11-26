# Vault states, vault PIN and expiry

## Status

Accepted 2026-11-26.

## Decision

The Passman icon in the Dux bar shows one of three states:

| Color | Meaning | Click |
|---|---|---|
| Red | `rbw unlocked` returns a non-zero code. | Runs `rbw unlock`. `rbw` shows its own graphical dialog. |
| Yellow | `rbw` is unlocked. The vault PIN is not given yet. | Opens the popup. |
| Green | `rbw` is unlocked and the vault PIN is given. | Opens the popup. |

- Dux checks `rbw unlocked` and uses only its return code. Zero means
  unlocked.
- The `rbw` lock timeout is outside the scope of Passman. `rbw` and its agent
  own it.
- The vault PIN is a separate six-digit PIN. It is not the desktop PIN and not
  the `rbw` master password.
- When the icon is yellow, the fill popup asks for the vault PIN together with
  the approval. A correct PIN turns the icon green.
- When the icon is green, each fill needs approval in the popup but no PIN.
- The PIN authorization expires only on suspend, hibernate or broker restart.
  The broker watches the `logind` sleep signal. A screen lock does not expire
  it.
- The broker checks the PIN against a stored verifier. It never stores the
  PIN.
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
- Dux needs the broker's PIN state to choose between yellow and green.
- How the verifier is created, changed and reset is open. See
  `open-decisions.md`.
