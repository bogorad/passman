# ADR HP-ELITE-005: YubiKey Runtime And Passkey Policy

Upstream: paranoid-ngo `d6cfa491`
`docs/adr/hp-elite/005-yubikey-runtime-and-passkey-policy.md`
Upstream status: Accepted (first recorded 2026-06-24).

## Why this binds Passman

Passman fills credentials in the browser. This ADR sets the passkey and
WebAuthn boundary for the production YubiKey on the same laptops.

## Decision (Passman-relevant parts)

- The production runtime mode is `presence-only`. The YubiKey gives
  presence and liveness only. Its FIDO HID, OTP keyboard and broad composite
  interfaces are not available to user sessions.
- The operator rejects passkey and WebAuthn use of the production key.
- Host-local device policy enforces this, below the browser. Browser
  configuration is defense in depth only, not acceptance evidence.
- A design that exposes FIDO HID again reopens the passkey and WebAuthn risk
  and needs a new explicit decision.

## Consequences for Passman

- Passman must not use the YubiKey as a passkey or WebAuthn authenticator.
- Passkey support is an open Passman decision (see `open-decisions.md`,
  section 4). This ADR does not decide it.

Omitted: Deployment, host, network, provisioning, evidence. Upstream ADR binds.
