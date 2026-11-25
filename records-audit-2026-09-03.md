# Records audit, 2026-09-03

Read-only audit of the accepted records against the design document, done on
nix-sp before any implementation. Sources are named by path. Line numbers are
as of 2026-09-03 and will drift. On the operator's instruction of the same day,
"there is no more corp-xray. fix the docs, remove the routes", this audit
carries no route material.

## What the records say about this design

- Policy Rev007 §12.2 and Integrated Threat Model v4 §5.12, both 2026-08-26,
  name `hp-elite/chrome-ext/passsman/` the design of record for the target
  vault client. Owning open decision: Policy §19.7 #50. Wording: "not
  implemented; requires a major rewrite".
- `docs/adr/project/012-production-cutover-readiness.md` lists
  `split-vault-client-architecture-50` under "non-blocking but cutover-gated".
- `docs/policy-draft/vaultwarden-ownership-and-escrow.md`, 2026-08-26, records
  the open vault ownership question, eleven invariants, and options A to D. Its
  suggested direction is option B: a person-held master password with opt-in
  consilium escrow.
- `docs/adr/provisioner/006-vaultwarden-per-person-vault-identity.md`, revised
  2026-08-21 and 2026-08-26: no second factor, in the operator's words
  "pin == password"; a strict local attempt limit is mandatory for any consumer
  that gates vault content on the PIN; the admin-known master password is
  transitional and "no new work may assume administrator-readable vault content
  as a durable property"; PIN provenance is an open question reserved for the
  operator.
- `docs/adr/hp-elite/007-screen-unlock-pin-and-session-lock.md`: the laptop
  PIN authority is an argon2id verifier at
  `/home/<user>/.hp-elite/screen-unlock-pin`, root-owned, read and written
  only through the `hp-elite-pin` setuid helper. A person can change the PIN
  through the power-menu tile, `scripts/hp-elite-pin-change.sh`, in source
  since 2026-08-27 and not yet seat-proven. An administrator reset arrives
  through the channel probe, `scripts/update-pin-reset.sh`. A user-changed PIN
  never uploads.
- `activity/2026-08-26-vaultwarden-move-is-half-applied.md`: the vault serves
  the Internet workspace, possibly Developer later; Corporate is SSO-only with
  no visible authentication; whether researchers keep the second, isolated
  `for-kasm` vault is an open question.

## Absences

- No entry in `hp-elite/knowledge/index.md` or `docs/knowledge/index.md`.
- No ADR names the extension, the broker, native messaging, or
  KeePassXC-Browser.
- No Bead matches `passsman`, `rbw`, `vault`, `autofill`, `bitwarden`,
  `credential agent`, `native messaging`, `keepass`, `browser extension`, or
  `padlock`.
- Beads `dpl-24u.16` and `dpl-y8q.61.6`, both cited by PROVISIONER-006, are
  not found by `bd show`.
- No Bitwarden or Vaultwarden browser seed exists anywhere in `hp-elite/`.

## Conflicts between the design and accepted records

1. **Master password posture.** Candidate B in section 13 reuses the
   SOPS-delivered, admin-known master password, which PROVISIONER-006 marks
   transitional. If the ownership question resolves to a person-held master
   password, Candidate A becomes the natural mechanism. The A/B fork and the
   ownership question are one decision.
2. **PIN store.** The design says the agent verifies the PIN and enforces the
   attempt limit. The existing authority is the HP-ELITE-007 store behind
   `hp-elite-pin`, which a person can already change and an administrator can
   reset. If the agent keeps its own verifier, the screen lock and the vault
   drift apart after a change or a reset. Under Candidate A, a PIN change must
   also re-wrap the master secret, so the PIN-change tool and the reset handler
   would need a hook into the agent.
3. **Passkeys.** Policy §12.2 puts passkeys through this client, assertions
   only. The design lists passkeys as a separate project.
4. **Compartment wording.** Policy and the threat model say "outside the
   workspace VM". The rooms are `systemd-nspawn` containers under PROJECT-006.
   The boundary the guard sits behind is a container boundary with a
   bind-mounted socket.

## Verified code facts, 2026-09-03

Read-only lane on nix-sp; grep and read only, no build, no eval.

- `custom/hpe-bluetooth` exists: list wiring at
  `hp-elite/hosts/hp-final/workstation.nix:730`, definition at `:849-853`. The
  design cited `667,771`; both are stale, a Developer-lease widget and
  `custom/hpe-dev-lease` sit there now. Corrected in the design document.
- Per-role container data, `nspawnName`, addresses, and browser, lives in the
  `browserRoles` block of `hp-elite/fleet.nix`, not at
  `browser-containment.nix:247-252`, which now holds Chromium download-policy
  comments. Corrected in the design document.
- Rooms in `fleet.nix`: `host`, `work` for `corporate`, `private` for
  `personal`, `research` for `researcher`, `developer` for `developer`. No
  room is named "internet"; "Internet" is the bar label of `private`.
- Browsers: `personal` runs `google-chrome`; `developer` runs `chromium`;
  `researcher` runs `firefox`; `corporate` is set per machine. Chrome and
  Chromium read native-messaging manifests and policies from different paths,
  so the Internet and Developer rooms need two manifests and two policies.
- No `ExtensionInstallForcelist`, `ExtensionInstallBlocklist`,
  `ExtensionSettings`, or native-messaging policy exists anywhere in
  `hp-elite/`. The design's claim holds.
- `rbw` is not a laptop command. It appears once, inside the `PATH` of the
  `hp-wifi-identity` wrapper at `hosts/hp-final/base.nix:53`, for
  `rbw generate --diceware 1`.

## `rbw` facts from the upstream README

- Server contact: `login`, `register`, `sync`, and `add`. The agent auto-syncs
  every `sync_interval` seconds, default 3600; `0` disables it.
- Local only: `ls` and `get` unlock the local vault without logging in.
- Unlock is by master password through `pinentry`. There is no PIN feature.
- `rbw-agent` holds keys in memory for `lock_timeout` seconds, default 3600.
  It also exposes an SSH agent socket, which must never be bound into a
  browser container.
- `rbw get` supports `--field`, and lookup by name, UUID, or URL.

## Changes made in this pass

- Created `README.md`, `records-audit-2026-09-03.md`, `open-decisions.md`, and
  `FUTURE-PLAN-firefox-research.md`.
- Corrected the two stale code anchors in the design document and added the
  dated 2026-09-03 workspace ruling to section 9.
- On the operator's instruction, removed the route material and the statement
  about the PROVISIONER-006 laptop seed from these documents before commit.
- No ADR, catalog index, Bead, or code was changed.
