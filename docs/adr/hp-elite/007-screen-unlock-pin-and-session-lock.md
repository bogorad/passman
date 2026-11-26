# ADR HP-ELITE-007: Screen-Unlock PIN And Session Lock Policy

Upstream: paranoid-ngo `d6cfa491`
`docs/adr/hp-elite/007-screen-unlock-pin-and-session-lock.md`
Upstream status: Accepted 2026-08-01.

## Why this binds Passman

Passman ties vault authorization to the desktop-unlock interval. This ADR
defines the desktop lock and the authority for desktop PIN checks.

## Decision (Passman-relevant parts)

- The desktop starts locked. Session lock is the only interactive desktop
  login gate. It locks before the session is shown and before the first frame
  on wake. Idle, suspend, manual lock, YubiKey removal and update apply also
  trigger lock. The compositor keeps the session locked if the client fails.
- A privileged helper checks the six-digit desktop PIN against a root-owned
  per-user Argon2id verifier. After five wrong attempts in a row, the helper
  refuses all attempts by that session user for 15 minutes.
- The initial desktop PIN comes from the same `for-public.pin` field as
  the vault PIN. Ordinary updates preserve the local verifier. A user
  change checks the current PIN and saves the new value to the encrypted
  registry before replacing the local verifier and locking the session.
  An administrator reset replaces the desktop PIN without the current PIN.

## Consequences for Passman

- Use trusted desktop lock state to clear vault authorization on lock.
- Desktop PIN verification, change and reset belong to the desktop session
  policy and its privileged helper.

## Known tension

This ADR describes a shared six-digit PIN for desktop and vault unlock.
The 2026-09-05 Passman ruling uses a separate vault PIN and keeps the
desktop verifier for desktop unlock.

Omitted: Deployment, host, network, provisioning, evidence. Upstream ADR binds.
