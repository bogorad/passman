# Implementation status — September 5, 2026

This is a source review of the current implementation wave, after foundation
commit `cfc8bae9`. It is not acceptance of an installed password manager.
Epic `dpl-8gdn` owns execution. The [combined plan](PLAN-chrome-combined.md)
retains the full scope; an unfinished connection below is work remaining, not
a decision to remove that feature.

The current backend assumption is pre-generated per-user credentials. This
permits implementation now and does not settle durable vault ownership.
Generation/capture currently require a matching existing host item, including
the synthetic registration tests. Creating the first vault item for a new site
with no existing match remains an unfinished registration connection.

The latest September 5 operator ruling changes vault authorization: use a
separate six-digit vault PIN in the first credential request's host ALLOW/DENY
popup after desktop unlock. Later requests still require approval without PIN
until desktop lock. Separate Unlock and routine five-minute PIN expiry are
removed. Manual Lock, restart and reset still revoke. The source implements
this contract, with the real-dialog and installed-surface proof boundaries below.
Direct host UI is current; notification integration is optional future work.

## Components present in source

| Component | Current implementation | Remaining connection or proof |
| --- | --- | --- |
| [Contracts](src/contracts/index.ts) and [native wire schema](src/contracts/broker.ts) | Runtime validation, field/flow roles, document context, plans, grants and flow/capture types. | Keep TypeScript and Go contracts aligned as generation/capture messages are added. |
| [Detector](src/detector/collector.ts) and [classifier](src/detector/classifier.ts) | Autocomplete, native labels and scoped ARIA, external native owners, bounded local groups, current/new/OTP roles, flow hypotheses, constrained assignment and abstention. | Full corpus, held-out compatibility and performance measurements. Current bounded rescans are not a measured incremental-performance claim. |
| [Chrome lifecycle](src/chrome/lifecycle.ts) and [frame registry](src/chrome/frames.ts) | Per-document roots/handles, mutation invalidation, focus/slot/hydration handling, cleanup and browser-derived frame identity. Navigation, permission changes and restart invalidate context. | Full packaged lifecycle/restore/permission evidence and installed-profile checks. |
| [Guarded filler](src/fill/index.ts) | Value-free prepare, one delivery, owner-realm setters, edit/role/visibility checks, reentrant invalidation and explicit partial outcomes. No submission. | Cross-origin frame exposure needs an adapter proof in addition to host approval; the current content adapter does not supply it. |
| [Flow engine](src/flows/index.ts) and [capture adapter](src/flows/dom.ts) | Login/generation/change/OTP planning, selected-flow capture validation, pending receipts and save/update state transitions connect through the real popup and native messaging to a synthetic host. Secret values are temporary during capture. | Identifier continuation remains a library component. Real-vault pending composition, recovery UI and installed-room save/update acceptance remain open. |
| [Rules and mappings](src/rules/index.ts) | Exact-origin/path rules, unique targets, role/owner/fingerprint validation, expiry, manual selection and mapping inspect/delete/disable. Original localized patterns cover English, Spanish, French, German and Russian. | Manual confirmation and reviewed mapping import are connected to the popup; automatic selector learning from a clicked field is not implemented. Wider vocabulary needs its own positive/negative fixtures. |
| [Extension worker](src/extension/background.ts), [content entry](src/extension/content.ts) and [package](packaging/README.md) | Local MV3 prototype with toolbar, status/locked message, inline activation, native approval/release and exact-document delivery. Missing native host fails closed. Selected-flow generation/capture/decision wiring and first-request locked activation passed synthetic browser checks. | Stable production identity, host status and room policy/mount installation remain open. The button beside the field remains a prototype of the final in-field experience. |
| [Native broker](native/README.md) | Go broker, locked startup, combined first-request PIN/approval, later per-request approval, account selection before extraction, one-use grants, embedding approval, persistent attempt limits, separate vault verifier adapter, peer policy, room bridge, real `rbw` adapter and Zenity host UI. The first request selects a sole matching account after unlock; multiple matches require an account-only chooser. | Production desktop integration, separate vault verifier provisioning, service/socket templates, protected configuration and room policy remain open. The real host composition remains desktop-locked until its trusted session adapter is connected. The real account, host-only rbw pinentry provider, pending-key delivery and production flow adapters remain integration work. |
| [Interactive test host](native/README.md#interactive-host-and-authenticated-room-socket) | Real `HostUI` with synthetic account/PIN/pending state. Native stdio mode supports isolated browser tests. Explicit `--listen` authenticates room bridges by UID, executable and cgroup, observes host lock records and resets authorization at desktop lock. | Three isolated X11 real-dialog tests and socket race checks passed, followed by the normal regression run below. The temporary Internet prototype is loaded; its live Wayland approval/fill remains pending. This test host is separate from the retained always-YES E2E shim and cannot read a real vault. |
| Generation and saved updates | `FilePendingStore` provides encrypted AES-GCM pending snapshots, replay/expiry/tombstone handling and atomic durable writes. `PendingService` implements SERVER-026 generation, selected-flow capture validation, host confirmation and save/update transitions. `FlowCommand` supports prepare, generate, capture, decide and cancel with session, lock, PIN-epoch and item-revision rechecks. | Production `FlowConfig` still needs protected host-key delivery, real `rbw` diceware generator composition, host confirmation and account-correct pending writer. Recovery is host-UI-only and has no installed wire/UI. OTP generation/provider remains separate and unsupported. |

## Current verification boundary

The current interactive increment has three real Zenity X11 browser tests and
a focused socket race check reported passing by the coordinator. The dialog
cases cover the first combined PIN/ALLOW/DENY window, later approval without
PIN, manual Lock reset, denial, wrong PIN and Escape with unchanged fields.
They use synthetic credentials and an isolated display. The temporary HPE
Internet Chrome run also showed the styled Wayland approval window, filled both
synthetic fields after one PIN prompt, and displayed two matching synthetic
accounts in the host chooser. These real-dialog results are separate from the
automatic suite below.

The final isolated HPE rerun completed September 5 at 14:03:24 UTC. It passed
**140 Chromium tests**, **111 TypeScript unit tests**, both TypeScript checks,
the full Go race suite and all five binary builds, including the interactive
host. The three real-dialog cases were deliberately skipped in this normal
rerun to preserve the coordinator's live UI work. All 92 executable corpus
variants passed; 53 of 145 variants remain planned across the research's 88
scenario rows. The remaining passes are 44 additional checks and four
infrastructure checks. This does not close all 88 scenario requirements.

The packaged-browser tests cover first locked fill/generation/capture, later
approval and denial without another PIN, manual vault lock, no page-load
approval, synthetic save/read-back and duplicate actions during confirmation.
Native tests cover trusted desktop transitions, separate verifier arguments,
DENY attempt accounting and cancellation without global revocation. A delayed
approval regression failed against the old 30-second preparation limit and
passed after aligning value-free preparation with the two-minute host dialog.

Current logs, exit statuses, corpus results and artifact hashes are under this
module's ignored `tmp/final-regression-20260905T140130Z/`. Its overall exit
status is zero. The test lane reports exact native source agreement with the
HPE tree and an empty formatting diff. Earlier evidence remains under the
worktree's `tmp/passsman-implementation-evidence/`; the earlier preparation
failure remains under `tmp/passsman-pin-first-run/`.
Automatic synthetic tests do not prove real PIN prompts. The separate real
X11 dialog checks advance host-UI proof, while desktop-lock integration, a
real vault and installed-room behavior retain their own acceptance boundaries.

## Temporary Internet Chrome setup — synthetic live proof

Coordinator-reported setup on HPE, September 5: Google Chrome in
`pers-browser` has loaded the unpacked extension from
`/opt/passsman-prototype/extension`, with ID
`hgnbpfgmpgoojlacnhknkcehcopngpfg`. The room bridge and synthetic interactive
host listener are running. This ID belongs to that temporary prototype and is
not a production signing identity. The host approval window and synthetic fill
were verified on the Internet page, and the multiple-match fixture displayed
the host account chooser. Developer Chromium, denied-room boundaries,
production vault access and fleet installation are not established by loading
this extension.

[tests/README.md](tests/README.md) defines the executable fixture manifest and
the difference between infrastructure tests and behavior assertions. The
coordinator's final Beads/activity record owns exact source revision, browser
versions, result files, counts and known failures. No count should be compared
directly with the 88 scenario rows without accounting for variants and test
classification.

Still unproven as a complete user surface:

- The packaged client in the actual Internet Chrome and Developer Chromium
  profiles, with working native policy and host account selection.
- Corporate and Research denial in their actual room/profile boundaries.
- Separate vault-PIN provisioning and host ALLOW/DENY prompt, persistent attempt
  limits, first request after desktop unlock, later requests without PIN, and
  fresh verification after desktop lock/manual Lock/restart/reset. Trusted
  desktop-session wiring and host status placement remain integration gaps.
- Real-vault read, generation recovery, capture/save/update and a successful
  approved cross-origin operation through all connected adapters.
- Naturgy compatibility is a user-requested regression target. It is unverified:
  the observed application assets returned `text/html` on HPE, so the form did
  not render. This does not establish a Bitwarden cause or Passsman support.
- Full 88-row behavior coverage, measured compatibility/performance, release
  source/build correspondence and deployed rollback.

Builds and tests run on HPE. The temporary Internet profile setup above is a
runtime change owned by the coordinator. This docs lane performed no host
actions; it makes no claim of a fleet release or real-vault change. Firefox
remains deferred;
Corporate remains excluded. See [THREAT-MODEL.md](THREAT-MODEL.md) for what the
current boundaries can and cannot protect.
