# Vault PIN helper `passsman-pin`

Date: 2026-11-26. Branch: `dev`.

## Decision

- The operator approved a small command that sets the six-digit vault PIN.
  The decision may be revised later.
- To set, change or reset the PIN, `rbw` must be unlocked. The `rbw` master
  password is the root of trust.
- The store keeps only a salted scrypt hash, in a file owned by the user with
  mode 0600 in a 0700 directory.

## Change

- New `native/cmd/passsman-pin` with `set`, `verify` and `status`.
- The broker now passes `--store` to the helper. The store check now needs the
  broker user as owner, file mode 0600 and parent mode 0700. Before, it needed
  root ownership, which a user-run `set` could not give.
- New Go modules `golang.org/x/crypto` and `golang.org/x/term`. `golang.org/x/sys`
  moved to v0.48.0, and the `go` directive moved to 1.26.0.

## Reason

Without a verifier, the broker could not accept a PIN, so no fill could work.

## Open

- A program that runs as the user can rewrite the store. This is inside the
  version 1 trust model.
- The real terminal prompt and a real `rbw` were not run. Tests inject both.
