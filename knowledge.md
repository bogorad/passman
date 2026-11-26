---
type: Knowledge Bundle
title: Passsman browser-to-host credential boundary
description: Local navigation for the combined Chrome implementation and host-owned credential boundary.
resource: .
tags: [passsman, browser-extension, credential-boundary]
timestamp: 2026-09-05T16:01:53+02:00
status: proposed
---

# Ownership and authority

This is the local proposed integration-boundary bundle. It is not a deployed
service inventory. Primary parent: [HP Elite knowledge](../../knowledge/index.md).
No child operational bundles. [README](README.md) is the local operator entry.
This small maintenance pass does not migrate or rewrite the parent catalog.

- [Design](chromium-smart-autofill-host-credential-broker.md): host authority,
  approval before extraction and existing lock/activation experience.
- [Combined Chrome plan](PLAN-chrome-combined.md): selected reuse scope,
  research analysis, implementation order, affected surfaces and acceptance.
- [Research input](research/README.md): preserved external input, not rules.
- [Implementation status](IMPLEMENTATION-STATUS.md): dated source snapshot and
  remaining integration/acceptance surfaces; not a runtime health claim.
- [Threat model](THREAT-MODEL.md): trust boundaries, permissions and limitations.
- [Source/build record](SOURCES.md): dependency and source correspondence.
- [Package](packaging/README.md) and [native broker](native/README.md): prototype
  installation contract, host interfaces and synthetic verification boundaries.
- [Open decisions](open-decisions.md): transitional provisioned credentials,
  the selected combined approach and unresolved durable ownership.
- [Dated records audit](records-audit-2026-09-03.md): historical evidence and
  source anchors; its catalog/Bead absence is not current work state.
- [Firefox future plan](FUTURE-PLAN-firefox-research.md): deferred Research work.

Binding decision dependencies:
[PROJECT-012](docs/adr/project/012-production-cutover-readiness.md),
[PROVISIONER-006](docs/adr/provisioner/006-vaultwarden-per-person-vault-identity.md),
[HP-ELITE-007](docs/adr/hp-elite/007-screen-unlock-pin-and-session-lock.md),
[SERVER-026](docs/adr/server/026-host-side-password-generation.md),
[HP-ELITE-005](docs/adr/hp-elite/005-yubikey-runtime-and-passkey-policy.md).
These records retain their deployed/provisioning authority. The operator's
2026-09-05 scoped Passsman ruling separates the vault PIN from the desktop PIN;
it is recorded in the local design and open decisions, without ADR edits.
Production seeding, change/reset and delivery reconciliation remain required
before installation; generated credentials are unchanged. Declared room/browser configuration
belongs to [fleet.nix](../../fleet.nix); overall project state belongs to
[current-state](../../knowledge/current-state.md).

# Lifecycle, state and recovery

The host owns credential storage, matching, approval, unlock, release,
generation, recoverable pending state and confirmed save/update. The extension
owns local interpretation, selected-flow capture and one approved injection.
No browser vault, credential cache or general rbw-agent socket is planned.
Worker or bridge restart cancels pending fills; recovery requires fresh context
and approval. The foundation assumes pre-generated per-user credentials and
PIN-gated host release. This is transitional; durable custody remains open and
does not block the initial increment. The separate six-digit vault PIN is
entered only in the first password request's host ALLOW/DENY popup after desktop
unlock. Later requests keep approval without PIN until desktop lock. There is
no separate Unlock action or routine five-minute PIN expiry. Manual Lock,
restart and reset revoke authorization. The desktop PIN authority remains
unchanged; production vault-PIN provisioning is still to be reconciled. Use
direct host UI now; notification integration is optional future work.

Source implementation is organized under `src/`, `native/` and `packaging/`.
The native source now includes real `rbw` and Zenity adapters, socket-activated
host composition, encrypted pending generation and the narrow flow protocol.
The status record distinguishes those source components from the unconnected
production adapters: protected pending-key delivery, real flow
writer/confirmation/generator composition, OTP provider, service/socket
installation, identifier continuation and host-bar/runtime proof. Their
absence is not a scope reduction.
The packaged popup connects fill, generation, selected capture and confirmed
save/update to the synthetic native host. A separate always-approve E2E shim
uses that same transport for unattended tests; it cannot access a real vault.
The interactive test host instead uses the real `HostUI` with synthetic
credentials. Its explicit `--listen` mode authenticates room bridges and
observes the outer host's lock records. This is a temporary prototype boundary;
the production host's session adapter and vault-PIN provisioning remain open.
The [native contract](native/README.md#interactive-host-and-authenticated-room-socket)
owns launcher settings and lifecycle. The implementation status and activity
own dated test and temporary-installation evidence; a loaded extension does not
prove a live approval or fill.
Implementation, packaging and browser acceptance follow that plan.
Deployment follows [DEPLOY.md](../../DEPLOY.md) and the project host/session
gates. No release, runtime health or recovery result is implied by this bundle.

# Verification and maintenance

The plan owns local browser acceptance; the research's 88 scenario rows are
required corpus inputs, not completed tests. Maintain this map when scope,
protocol ownership, PIN/vault custody, packaging, acceptance or authority changes.
Preserve the input and dated audit as history. Implementation evidence: epic
`dpl-8gdn`;
local reconciliation: `dpl-8gdn.11`. Earlier research intake: `dpl-xs11`.
Naturgy is a user-requested compatibility target, but remains unverified
because its application assets returned `text/html` on HPE. Do not infer a
Bitwarden cause or claim Passsman support from that observation. Do not place
secrets, raw DOM, or transient runtime proof in this bundle.
