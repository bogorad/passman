# Combined Chrome implementation plan

Status, 2026-09-05: implementation is authorized and underway under epic
`dpl-8gdn`. The current increment starts the foundation; the operator does not
expect a finished product in this increment. The full combined scope below
remains the target. Source work is not installed-browser acceptance.

The [implementation snapshot](IMPLEMENTATION-STATUS.md) records current source
and unfinished connections. The [threat model](THREAT-MODEL.md) records current
permissions and trust limits. Neither changes the full scope below; preliminary
fixture results do not close the epic or prove installed-room behavior.

Use the completed [research](research/README.md), especially sections 4–11.
Do not repeat its extension census. It remains input, not an ADR or test result.
This plan replaces the older fork-first and login-only implementation proposals
in the [host-broker design](chromium-smart-autofill-host-credential-broker.md).

## Architecture and current assumptions

Build one browser-independent detection/classification core, a thin Chrome
adapter, and separate host-owned credential policy. Combine semantic parsing,
local groups, constrained role assignment, focus targeting, incremental
discovery, shadow-tree handling, declarative site rules, and user mappings.
Use one coherent engine. A wholesale extension fork and KeePassXC protocol
emulation are not the selected path. Record exact revision, license, file and
notices before incorporating upstream code, tables, dictionaries or fixtures.

Deliver Google Chrome in Internet and Chromium in Developer. Use the same
Manifest V3 extension with browser-specific installation wiring. Access follows
the room role, not the browser executable. Corporate is always excluded,
including Corporate Chromium. Research Firefox stays in its
[future plan](FUTURE-PLAN-firefox-research.md); no Firefox adapter ships now.

Latest operator instruction: assume credentials for each user are pre-generated
for now. Use the provisioned per-user backend and the PIN-gates-agent approach
for this foundation. This is the transitional posture in PROVISIONER-006, not
a decision that administrators must retain vault access. Durable custody remains
in [open decisions](open-decisions.md) and does not block this increment. Do not
invent a credential field, rotate credentials or copy values into browser storage.

The host owns vault matching, account selection, unlock, approval, release,
password generation, recoverable pending state and save/update confirmation.
**Host approval must precede `rbw get`.** The browser has no vault or credential
cache. It prepares a value-free plan and receives only one operation's approved
fields. It never receives a vault list, other-site credentials or unlock keys.
SERVER-026 governs host-side generation and separates generation from saving.
Site constraints do not permit silent changes to an existing password or an
unapproved exception to the accepted generation policy.

## Required combined scope

| Area | Required behavior |
| --- | --- |
| Semantics | Ordered autocomplete grammar with validity, section and WebAuthn context; native labels, tree-scoped ARIA, identifiers, local headings and reviewable localized data. Malformed tokens remain weak hints. |
| Groups and roles | Native `.form` ownership, including external controls, then bounded local groups and giant-form subgroups. Separate field scores, flow hypotheses and credential need. Constrained assignment and explicit abstention; no document-wide maxima. |
| Dynamic pages | Document/root registries, weak live handles, revisions, relevant attribute/label invalidation, bounded mutation work, focus repair, hydration revisits, slots and cleanup. Chrome closed-root access stays behind its capability adapter. |
| Login | Explicit toolbar/inline activation, username/password login, password-only reauthentication and identifier-first continuation. Carry scoped selection metadata between steps; obtain fresh approval on the next secret step. |
| New credentials | Registration, reset and current/new/confirmation password changes. Host generation creates recoverable pending state before release. Saved current secrets never enter new-password or confirmation fields. |
| Challenges | Selected OTP filling as strings, including leading zeroes and segmented controls. Keep OTP, recovery code, static PIN and CVC distinct. Explicit selected recovery-code/manual-field operations retain their own role and approval context. |
| Save/update | Capture only an identified, selected flow under explicit policy. Host pending state distinguishes failure, unknown outcome and likely success. Require host confirmation; never save OTP as a password or overwrite another selected account. |
| Compatibility | Manual single-field selection, persistent user mappings, declarative site rules and localized matching are required. Non-secret preview, confirmation, exact scope, one live match, inspect/delete/disable, positive and negative fixtures. |
| Frames | Authorize top origin and recipient frame separately. Support explicitly approved identity-provider frames with direct document targeting. Reject unapproved frames; opaque/related-origin frames need established adapter identity or abstention. |
| Writes | Preserve edits unless overwrite is approved. Revalidate around focus, awaits and events. Use owner-realm setters and tested minimal event sequences. Return filled, abstained, cancelled or partial outcomes. |
| Release quality | All 88 report scenario rows and enumerated mutation variants; source/license/build ledger, threat model, permissions rationale, installable Chrome/Chromium artifacts, measured results, limitations and rollback instructions. |

Automatic page-load fill is optional later work in report section 11 phase 7.
Automatic submission is excluded. TOTP generation, passkey-provider behavior,
Firefox delivery, card/identity autofill suites and remote-desktop pixel access
are separate work. Recognizing a role does not mean the client possesses its
secret. No remote DOM inference, remote executable rules, generic page-to-vault
bridge, clipboard fallback or all-frame secret broadcast is allowed.

## Current vault PIN and approval experience

Operator ruling, 2026-09-05: use a **separate six-digit vault PIN**. On the
first password request after desktop unlock, the direct host popup includes
that PIN field and **ALLOW / DENY**. After successful verification, every
later request still needs ALLOW / DENY, but no PIN until the desktop locks
again. There is no separate Unlock action and no routine five-minute PIN
expiration. Notification integration is optional future work.

- Desktop unlock only begins a new session interval; it does not authorize
  credential release. Desktop lock cancels pending requests and clears vault
  PIN authorization. The host must observe trusted desktop state, not accept
  a browser claim about screen locking.
- The host popup shows page/recipient origins, operation and account choice.
  ALLOW authorizes one operation only, before `rbw get`. The PIN stays in host
  UI and never enters native messages or the extension. Denial extracts nothing.
- The existing red/closed and green/open status colors stay. Manual Lock
  revokes immediately without a PIN; the next request then verifies again.
  Restart, PIN reset/replacement and lost backend agreement remain revocation
  cases. They are safety events, not a periodic PIN timeout.
- Passive locked detection keeps **“Form detected, but vault locked”** at the
  top right and performs no account lookup or extraction. Explicit toolbar or
  field activation can start the first-request popup while vault PIN
  authorization is absent. A closed shadow root encapsulates the field icon;
  the page cannot grant host approval.
- Extension, native manifest, narrow socket and host status remain scoped to
  Internet and Developer. Corporate and Research stay excluded from this
  increment. Never restart Waybar by hand.

PROVISIONER-006 and HP-ELITE-007 still describe the deployed shared PIN.
This scoped prototype ruling replaces reuse of that PIN here; it does not
change the desktop PIN or generated credentials. Separate vault-PIN seeding,
change/reset and delivery must be reconciled before production installation
under the generated-secrets playbook. ADRs remain unchanged.

## One operation across the boundary

1. Content builds a value-free plan with live handles, group/revision,
   role/source assignments, operation and overwrite policy. Discovery may
   inspect emptiness but must not serialize values or page HTML.
2. The Chrome worker validates runtime schemas and browser-provided sender,
   tab, frame and document identity. DOM origins and supplied IDs are not
   authority. Keep profile/private context, route revision and document nonce
   distinct. Forward only the validated request through native messaging.
3. The host authenticates the role-specific endpoint and checks exact origins,
   operation, lifetime and desktop state. Its popup verifies the separate vault
   PIN when required and obtains account selection and approval before
   extraction. For embedded login it shows both
   top and frame origins. A shared container UID alone is not room identity.
4. Bind one-use authorization to room, browser session, profile/private context,
   document/frame, origins, item, operation, plan digest and expiry. The host
   is final release authority; the worker also owns recipient targeting and
   browser lifecycle cancellation. Recheck lock/revocation before release.
5. Deliver only to the approved document. Recheck exact target, owner, group,
   role, visibility, editability and edits before each write and after reentrant
   events. Never choose the next matching selector, write a value attribute or
   trim/truncate a secret. A changed target requires a new valid plan.
6. Return an explicit outcome and consume the grant. A partial write is not
   an atomic security transaction. Clear references promptly; the approved site
   can read its filled value, and JavaScript cannot guarantee zeroization.
   Lock cannot retract a value already delivered.

The host authenticates its endpoint; it cannot independently attest a DOM.
Browser context is trusted within the extension/browser threat model. Never
expose vault files, the general rbw-agent socket or its SSH-agent socket to rooms.
Native disconnect, worker restart, navigation, expiry, revocation and relevant
group changes cancel grants. Do not persist secrets or replay grants through a
restart. Persist only scoped non-secret mapping/continuation metadata where
appropriate; pending credentials belong on the host. Register worker listeners
at initialization.

Always-on locked detection needs content-script site access; `activeTab` alone
does not meet that requirement. Document required HTTP(S) scope, frame access,
native messaging and APIs actually used. Revoked permissions produce a clear
unavailable result. Limit web-accessible resources and package rule data locally.

## Implementation work and affected surfaces

Beads owns dependencies, claims and current execution state. Eleven children
keep corpus work and documentation independent of shared contracts. This is a
navigation map, not a copy of the ticket contracts.

| Child | Deliverable | Owning surface |
| --- | --- | --- |
| `dpl-8gdn.1` | Contracts and build foundation | Local schemas and package/build metadata |
| `dpl-8gdn.2` | Combined detector and classifier | Browser-independent core |
| `dpl-8gdn.3` | Chrome adapter and dynamic discovery | Content roots, targets, collection and lifecycle |
| `dpl-8gdn.4` | Authorized filling and frame policy | Worker registry and content fill engine |
| `dpl-8gdn.5` | Broker, native bridge and PIN lifecycle | Local native code and host integration |
| `dpl-8gdn.6` | Generation, change/reset, OTP and capture/update | Operation-specific core/content/host work |
| `dpl-8gdn.7` | Mappings, site rules, localization, manual fields | Compatibility data and selection UI |
| `dpl-8gdn.8` | Chrome/Chromium packaging and lock UI | Policies, manifests, host bar and inline UI |
| `dpl-8gdn.9` | Browser acceptance and release artifacts | Packaged browser checks and delivery docs |
| `dpl-8gdn.10` | Full scenario corpus | Fixtures, manifest and expected outcomes |
| `dpl-8gdn.11` | Local document reconciliation | Local Markdown and knowledge map |

Integration points include `hp-elite/browser-containment.nix`,
`hp-elite/fleet.nix`, `hp-elite/hosts/hp-final/workstation.nix`, and the existing
`hp-elite-pin` helper plus reset/change consumers. Re-read exact source before
editing; the [September 3 audit](records-audit-2026-09-03.md) is a dated map.
Google Chrome and Chromium need their respective native-host/policy locations
and fixed extension allowlisting. Do not change provisioning schema just to
start the extension. Any later generated-secret schema change follows its
owning playbook.

## Acceptance and delivery evidence

Implement every section 10.2 row with DOM/styles, roles, groups, permitted and
forbidden assignments, temporal mutations, frame context and expected outcome.
The 88 rows are required inputs, not completed tests. Include positive
generation/change/OTP and approved-frame cases; their negative counterparts
must not turn the positive requirements into blanket refusal.

Use synthetic credentials first. Before real-secret tests, prove exact
origin/frame/document authorization, role separation, denied extraction, replay
refusal and lock/revoke handling. Exercise user edits, account identity, target
replacement after a first write, worker restart and private-context separation.
Test pending-generation recovery, declined save, failed login, mismatched
confirmation and OTP exclusion from saved passwords.

Require zero unauthorized-origin releases and forbidden-role assignments in
the controlled suite. Measure precision/recall, group/flow quality, abstention
and end-to-end fill separately from security failures. Measure work slices,
mutation/interaction latency and memory retention on named hardware and browser
versions. Separate manual and automatic recognition results; example timing
values in the report are not measured release results.

Build and test on HPE, never nix-sp. Exercise actual packaged extensions in
Internet Chrome and Developer Chromium. A DOM emulator or host-shell check
does not prove those surfaces. Verify absent access in Corporate and Research
and verify the separate vault PIN in the first request's ALLOW/DENY popup,
later approval without PIN, and fresh PIN verification after desktop lock.
Also cover denial, wrong PIN, manual Lock, restart and reset revocation; waiting
five minutes must not itself require another PIN. Preserve the status colors.
Include observations that fail
without the implementation. Keep runtime evidence in Beads/activity. No Firefox
parity or installed-session change is implied by foundation work.

The completed epic must deliver installable artifacts, source/build
correspondence, dependency locks, notices, threat model, permissions rationale,
fixture results, limitations and rollback instructions. Deployment and store
publication follow their separate authorized boundaries.
