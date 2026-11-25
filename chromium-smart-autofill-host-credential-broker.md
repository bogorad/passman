# Chromium Smart Autofill with Host-Side Credential Approval

Status, 2026-09-05: implementation is underway under `dpl-8gdn`. This document
owns the host boundary and lock/approval behavior. The
[combined implementation plan](PLAN-chrome-combined.md) owns the full feature
scope and work sequence. This source increment is not a finished product or
an installed-browser acceptance result.

**Current operator ruling, 2026-09-05:** use a separate six-digit vault PIN,
entered in the first password request's host **ALLOW / DENY** popup after
desktop unlock. Later requests still require approval, without PIN, until
desktop lock. No separate Unlock action or routine five-minute PIN expiry.
Manual Lock, restart and reset remain revocation cases. Direct host UI is the
current delivery path; notification integration is optional future work.
This changes the Passsman prototype contract. The deployed shared-PIN wording
in PROVISIONER-006 and HP-ELITE-007 is retained as provisioning history; those
ADRs and generated credentials are unchanged. Separate vault-PIN provisioning
must be reconciled before production installation.

## Purpose

Build a Chromium/Chrome extension that understands authentication forms and
performs approved login, generation/change, OTP and selected-field operations,
while keeping password storage, credential selection and authorization on the
host. Controlled save/update also stays host-approved.

The browser extension is **not a password manager**. It is a form-understanding and credential-injection component.

The host system remains the credential authority and uses `rbw` as the Bitwarden CLI backend.

---

## Executive architecture

```text
Chromium
└── credential-fill extension
    ├── detects authentication forms / fields
    ├── distinguishes current/new/OTP roles and local groups
    ├── handles SPAs, dynamic forms, shadow DOM, etc.
    ├── knows current top-level URL + frame URL
    └── contains NO vault and NO credential cache
          │
          │ Native Messaging
          ▼
    tiny native bridge
          │
          │ narrow Unix socket
          ▼
Host credential broker
    ├── looks up matching rbw metadata
    ├── opens trusted host-system approval UI
    ├── user chooses/approves credential
    ├── owns generation, pending recovery and confirmed save/update
    └── only after approval, for saved credentials:
          rbw get <specific-entry>
          │
          ▼
       password
          │
          ▼
extension → specific field(s) → website
```

Chrome Native Messaging is a suitable browser/host boundary. Chromium can restrict a native host to an exact extension ID using `allowed_origins`; native messaging is callable from an extension page/service worker rather than directly from a content script; and Chrome communicates with the host using framed JSON on stdin/stdout.

The critical rule is:

> **The approval happens before `rbw get`.**

The host should not extract a password and then ask permission. That would make the approval UI cosmetic rather than authoritative.

---

# 1. Use the selected combined design

The operator selected the full combined design in the supplied research on
2026-09-05. Implement one browser-independent core and a thin Chrome adapter.
Semantic parsing, native ownership, local grouping, competing role/flow scores,
constrained assignment, focus targeting, incremental roots and safe insertion
belong to one coherent engine. Manual fields, mappings, site rules and localized
data are required compatibility controls, not optional fallbacks to postpone.

KeePassXC-Browser is a reference for native-host separation and selected browser
techniques. It is not the chosen wholesale fork. Generation, save/update and OTP
filling remain in the combined scope; their authority and storage live on our
host. The [plan](PLAN-chrome-combined.md) maps the report to implementation.

---

# 2. Reuse techniques with explicit provenance

The completed [research](research/README.md) explains the complementary
techniques from Bitwarden, KeePassXC, Proton, AliasVault and the other surveyed
implementations. Keep observation, classification, authorization and insertion
separately testable. No borrowed heuristic may override host origin policy.

Implement the combined behavior specification. Before copying any upstream
code, table, dictionary, model parameter or fixture, record its exact revision,
file, applicable license and required notices. Do not import a browser vault,
whole-project state machinery or broad synthetic-event sequence just because
one useful technique came from that project.

---

# 3. `rbw` as the backend

`rbw` is a suitable backend because it can separately provide metadata/search behavior and fetch individual credential fields.

The desired host process is two-stage.

## Stage 1 — metadata lookup

For example:

```text
https://accounts.example.com/login
        ↓
rbw metadata lookup
        ↓
Possible entries:

    Example Corp — chuck@example.com
    Example Corp Admin — admin@example.com
```

At this point, **no password needs to enter Chromium**.

The host can display the candidate accounts in its own trusted UI.

Example:

```text
┌──────────────────────────────────────────────────┐
│ Credential request                               │
│                                                  │
│ Website                                          │
│ accounts.example.com                             │
│                                                  │
│ Browser request                                  │
│ Chromium / Developer                             │
│                                                  │
│ Credential                                       │
│ Example Corp                                     │
│ chuck@example.com                                │
│                                                  │
│ Vault PIN: [ ****** ]  (first request only)        │
│          [ DENY ]        [ ALLOW ]                 │
└──────────────────────────────────────────────────┘
```

## Stage 2 — actual extraction

The PIN field is present only when vault authorization is required in the
current desktop-unlock interval. This is one direct host popup, not a separate
Unlock dialog or notification. Later requests omit the PIN field but keep
account selection and ALLOW / DENY.

Only after **ALLOW** and any required vault-PIN verification does the host perform the equivalent of:

```text
rbw get <entry-id> --field=password
```

and return that specific field to the browser.

This preserves the invariant:

```text
authorization
    happens before
secret extraction
```

---

# 4. Separate the Native Messaging shim from the credential broker

The Chrome Native Messaging executable should **not itself be the credential authority**.

Instead:

```text
Chrome
   │
   └─ starts →
       paranoid-credential-nmh
               │
               │ Unix socket
               ▼
       paranoid-credential-agent.service
               │
       ┌───────┴────────┐
       │                │
     rbw            host GUI
```

## Native Messaging shim responsibilities

Keep the shim deliberately small:

- decode Chrome Native Messaging frames;
- validate basic request structure;
- forward requests over a local Unix socket;
- return responses to the extension;
- contain no vault logic;
- contain no password-management policy;
- contain no durable secret state.

## Host credential broker responsibilities

The host daemon owns:

- credential matching;
- origin validation;
- approval UI;
- `rbw` interaction;
- desktop-bound vault authorization and separate vault-PIN verification;
- PIN attempt limiting and lockout;
- operation expiry and lock/restart/reset revocation;
- request correlation;
- concurrency;
- policy;
- optional audit events;
- credential release;
- host-side generation and recoverable pending-generation state;
- selected-flow capture policy and explicit save/update confirmation.

The last two additions matter as much as the rest. The lock the person sees is
the agent's lock, and the limit that defends it is the agent's limit. Neither
lives in the browser.

This makes the security boundary much easier to reason about.

---

# 5. Browser-container design

For a containerized Chromium environment:

```text
browser container
    Chromium
    extension
    credential-nmh
       │
       │ /run/paranoid/credential-agent.sock
═══════╪════════ compartment boundary
       │
host
    credential-agent
       ├── rbw
       └── trusted Wayland UI
```

The browser container gets access only to a **narrow broker socket**.

That socket is also the per-workspace boundary. It is bound into the internet
and developer containers and no others, which is what makes the extension
inoperable everywhere else (section 9).

Do **not** bind the `rbw-agent` socket directly into the browser container.

The browser should have only an RPC equivalent to:

```text
"Ask the human whether this credential may be released
for this browser origin and this login form."
```

That is the intended security boundary.

---

# 6. Origin-bound authorization

A credential request must contain more information than:

```text
give me password 123
```

A better request contains:

```text
request-id
top-level origin
frame origin
tab/frame identity
credential candidate
requested fields
fill purpose
document/navigation identity
random nonce
```

For example:

```text
topOrigin:   https://accounts.google.com
frameOrigin: https://accounts.google.com
credential:  8b76...
fields:      [username, password]
purpose:     login
```

The trusted host dialog should show the browser-reported origin.

The hostname displayed for authorization must not be taken from arbitrary page text or DOM contents.

The page itself is hostile input.

---

# 7. Cross-origin frames

The full combined scope supports explicitly approved cross-origin identity-
provider frames. Top-level trust never authorizes an embedded frame by itself.
Authorize the exact top and recipient origins separately and target only the
approved browser document/frame. Unapproved frames receive no secret.

Example:

```text
top page:      example.com
password form: login.some-other-domain.com
```

The host approval dialog must show **both** origins.

For example:

```text
Top-level site:
    https://example.com

Credential frame:
    https://login.some-other-domain.com
```

Opaque/sandboxed frames, `about:blank` and `srcdoc` require reliable adapter
identity and explicit policy; otherwise abstain. Never trust an iframe's DOM
`src`, a hostname prefix or all-frame discovery as permission to release.

---

# 8. Navigation race protection

The response must be bound to the exact document/frame that initiated the request.

Consider:

```text
request on site A
        ↓
user approves
        ↓
tab navigates to site B
        ↓
secret response arrives
```

The extension must discard the response.

A request should therefore be bound to:

- tab;
- frame;
- document/navigation generation;
- origin;
- request nonce.

Any relevant navigation invalidates the authorization.

---

# 9. User interaction model

## Activation

The simplest initial UX is explicit toolbar activation.

```text
user reaches login screen
        ↓
clicks extension icon
        ↓
extension examines CURRENT page
        ↓
extension identifies login fields
        ↓
host broker searches matching credential metadata
        ↓
trusted HOST dialog appears
        ↓
user selects + approves credential
        ↓
host extracts password
        ↓
extension fills exactly the approved fields
```

There is no requirement for a Bitwarden-like browser popup.

If there is exactly one candidate, the host dialog approves that candidate.

If there are several candidates, **the host dialog becomes the account selector**.

This has a useful security property: credential metadata does not need to be displayed inside Chromium beyond what is necessary for the request protocol.

## The lock indicator

Ruled 2026-08-21: the person gets one lock indicator, and it states the vault's
condition in a single glance.

```text
closed padlock, RED      vault LOCKED
open padlock, GREEN      vault UNLOCKED
```

The red/closed and green/open colors stay under the September 5 ruling.
Manual Lock revokes immediately and asks for nothing. There is no separate
Unlock action; an explicit credential request opens the host approval popup
and asks for the separate vault PIN when needed, as described in section 13.

The indicator shows the state; it does not hold it. What it renders is the
host agent's real condition, and section 13 sets out why that distinction
is load-bearing.

## Locked: the detected-form overlay

While the vault is locked, a detected login form produces a message overlay in
the **top-right** of the page, reading exactly:

```text
Form detected, but vault locked
```

That is passive locked-state detection. It fills nothing and performs no
credential request or metadata lookup. A state-only query can report status
without account information. Explicit field or toolbar activation may still
start the first-request host popup; it does not require a separate Unlock.

The overlay reports the extension's own state and must never report the vault's
contents. It appears whenever a login form is detected while locked, whether or
not a matching entry exists. The alternative — showing it only for sites the
person has an account on — turns a locked browser into an oracle: a hostile
page could enumerate where someone banks without unlocking anything, without a
click, and without ever releasing a secret.

This is an explicit policy independent of backend cache behavior. Passive
detection never matches accounts; the message stays identical for matching
and non-matching sites. A user-requested host operation performs matching under
host policy. This does not claim deployed behavior for the new client.

## The in-field request icon

The extension renders a small icon **inside** the detected entry field.
Clicking it requests the host approval flow, including the separate vault PIN
when required. The first request must be reachable before vault authorization.

Both entry points — the icon and the toolbar activation above — join the same
flow at `extension examines CURRENT page`. There is no second, shorter path.

The icon is extension chrome drawn on hostile ground, since section 6 already
establishes that the page is hostile input. It therefore carries its own rules:

- it renders in a **closed** shadow root for encapsulation;
- extension-owned UI is identified by object identity, not a spoofable tag;
- page-controlled layout can cover, imitate or interfere with it, so it is
  not a trusted approval surface. A page-generated event cannot mint a grant.

And the rule that matters most: the icon starts the flow, it never bypasses
approval. It replaces a toolbar click, not the host dialog. Clicking it still
produces an origin-bound request, and the password still arrives only after
**ALLOW** in the host-native dialog. ALLOW applies once. There is no state — unlocked
included — in which the icon fills a field by itself.

## Where the lock indicator lives

Ruled 2026-08-21: the indicator lives in the **system top bar** — the desktop
shell bar on the laptop, host-side — and **not** in the Chrome toolbar. It is
present on the **internet and developer workspaces** and absent everywhere
else.

The reasoning is the same one that shapes the rest of this document. Trust
lives host-side. An indicator drawn by the browser is an indicator that stops
being trustworthy exactly when it matters, because a compromised browser is
the condition the padlock is supposed to stay honest about, and every other
trust-bearing surface here — the approval dialog, the credential metadata, the
secret itself — was already moved out of Chromium. Putting the vault's master
control back inside the browser would have undone that for convenience.

It also reuses a pattern the fleet already runs. `custom/hpe-bluetooth` in
`hp-elite/hosts/hp-final/workstation.nix:730,849-853` (anchors corrected
2026-09-03; the earlier `667,771` had drifted) is a Waybar module that polls
a host helper for JSON state on an interval and opens a host-side chooser on
click. A polled status indicator with a click action is precisely what the
padlock is, so this is an instance of an existing shell button rather than a
new kind of thing.

The cost is real and is accepted rather than argued away: the indicator is out
of sight while the person is looking at the browser, which is the moment the
vault's state matters most. The overlay and the in-field icon soften that, but
they do not remove it. It also costs host shell work, and it is per-laptop
rather than per-browser-profile, so one padlock speaks for every profile at
once.

## The extension exists only where the indicator does

Ruled 2026-08-21: on every workspace other than internet and developer, the
extension is **not loaded at all**. If someone loads it themselves anyway, it
fails, because it has no access to the host agent.

This settles what would otherwise have been a gap. There is no workspace where
a person meets a login form and is offered an unavailable credential operation:
on those excluded workspaces there is no extension,
so no detection, no overlay, and no in-field icon. Autofill is simply not
offered there. The indicator therefore appears on exactly the workspaces where
the extension can work, and the two decisions describe one boundary rather than
two.

Per-workspace scoping is enforceable today. Each role already runs its browser
in its own nspawn container with its own profile, defined per role in the
`browserRoles` block of `hp-elite/fleet.nix` — the per-role `nspawnName`,
container addresses, and browser — which `browser-containment.nix` iterates
(anchor corrected 2026-09-03; the earlier citation of `browser-containment.nix`
lines 247-252 had drifted) — so the container boundary is the natural place to
scope this and it already exists.

The [September 3 audit](records-audit-2026-09-03.md) found no extension policy
or native-messaging wiring at that time. Installation and room isolation are
now implementation work in `dpl-8gdn.8`, not accepted deployed behavior. Verify
the actual intended profiles and room boundaries before claiming delivery.

The two halves of that work are not equally strong, and the design rests on the
stronger one:

- **Policy-based non-installation is the weaker half.** It governs what a
  browser installs by configuration, and configuration is the kind of thing
  that can be wrong, be missing on one host, or be worked around by a person
  with sufficient access to their own profile. Treat it as tidiness.
- **The structural guarantee is the boundary.** The native-messaging host
  manifest and the agent's Unix socket exist **only** inside the internet and
  developer containers. In any other workspace the extension cannot reach the
  host agent at all. It fails closed by absence: there is no socket to find, no
  manifest to point at one, and therefore nothing to bypass.

That distinction matters for how the guarantee is verified. Proving the policy
is deployed proves that a browser was told not to install something. Proving
the socket and manifest are absent from a container proves the extension could
do nothing there even if every policy failed at once. The second is the claim
this design makes.

> **Amended 2026-09-03, operator ruling.** The workspace set above is
> superseded. The operator ruled: "the passman will live in the following
> workspaces: internet, research, dev. never in corp. however, research-wks is
> firefox. if is different, so we need to add FUTURE-PLAN for it, do not
> implement ff-extension yet." Read every "internet and developer" in this
> document as "internet and developer now, research later". The Research room
> runs Firefox, so its variant is a plan only, in
> [`FUTURE-PLAN-firefox-research.md`](FUTURE-PLAN-firefox-research.md), and no
> Firefox extension is implemented yet. The Corporate exclusion is unchanged.
> The indicator follows the extension: it appears on Research only when that
> variant exists. The room names in source are `private` (bar label
> "Internet"), `research`, and `developer`; see `README.md`.

---

# 10. Smart autofill remains entirely browser-side

The password backend does not need to understand HTML.

The extension can first construct an opaque fill plan:

```text
FillPlan

username → __field_17
password → __field_21
submit   → false
```

No secret is involved yet.

After host authorization:

```text
CredentialResponse

username = chuck@example.com
password = ********
```

the extension executes:

```text
fill __field_17 with username
fill __field_21 with password
```

This separation is important:

```text
page understanding
    happens before
credential release
```

Opaque field identifiers are preferable to sending arbitrary CSS selectors or page-controlled descriptions to the host.

---

# 11. Multi-step login flows

The design naturally supports modern login sequences such as:

```text
page 1
    email
    ↓ Next

page 2
    password
    ↓ Next

page 3
    OTP
```

The extension observes each DOM state independently.

Each secret step gets fresh host approval. Carry only scoped selected-item
metadata, approved origins, tab/profile context, document/route lineage and
expiry between steps. Rediscover the next group. Cancel on changed account,
unrelated navigation, lock, expiry or a transition into a different flow.

OTP values stay separate from account passwords, recovery codes and PINs.
The full scope fills selected OTP strings and segmented components; TOTP
generation remains a separate subsystem. Generation, reset/change and selected-
flow capture follow the [combined plan](PLAN-chrome-combined.md), with host-owned
pending state and explicit save/update confirmation.

---

# 12. The browser eventually sees the password

This architecture cannot make the password cryptographically invisible to Chromium.

When the extension performs something equivalent to:

```javascript
passwordElement.value = password
```

the password exists inside Chromium and becomes available to the target page in the same ways any filled credential is available.

What this design can eliminate is:

```text
permanent browser vault
encrypted password database in browser
vault unlock state in extension
long-lived credential cache
password clipboard
password displayed in browser extension UI
automatic extraction without user authorization
```

After filling, the extension should immediately drop references to the secret.

JavaScript does not provide reliable cryptographic memory zeroization, so the correct security claim is:

> **Transient browser exposure after explicit authorization**

not:

> **Password securely erased from browser memory**

---

# 13. Vault lock state and credential authorization are different controls

## Two controls, two threats

`rbw` may maintain unlocked vault material for some configured period.

That is independent from the release authorization.

For example:

```text
rbw vault:
    unlocked for 30 minutes
```

while simultaneously:

```text
credential release:
    requires explicit host approval every time
```

Those controls protect against different threats.

The first password request after desktop unlock starts the entire interaction:

```text
explicit credential request
        ↓
one host ALLOW / DENY popup, with separate six-digit vault PIN
        ↓
successful PIN verification under host attempt limits + approval
        ↓
host uses the provisioned per-user backend
        ↓
password extraction
        ↓
browser fill
```

The host owns metadata matching and account selection. Passive browser
detection never consults matching metadata. Every later request still opens
ALLOW / DENY, but the PIN is not asked again until desktop lock or a revocation
event. The browser cannot report itself as desktop-unlocked to bypass this gate.

## Locking is instant and never asks for the PIN

Manual Lock revokes vault authorization immediately — no PIN, confirmation or
delay. Desktop lock also clears authorization and cancels outstanding requests.
The next request asks for the PIN inside its approval popup. There is no
standalone Unlock action.

This is a security decision, not a convenience one. The lock is what a person
reaches for when something is wrong: someone at their shoulder, a page that
looks off, a laptop about to be left alone. A control that interrogates the
person before it protects them is a control they will not reach in time.
Requiring a PIN to lock would also invert the risk, letting anyone who cannot
unlock the vault also stop it being locked.

## The vault PIN is separate from the desktop PIN

Operator ruling, 2026-09-05: verify a separate six-digit vault PIN on the first
password request after desktop unlock, in that request's ALLOW / DENY popup.
Keep the successful verification only for the current desktop-unlock interval.
Every request still requires explicit approval. The PIN stays in host UI and
never enters browser messages or storage.

PROVISIONER-006's `pin` field and HP-ELITE-007's current verifier still describe
the deployed shared PIN and its change/reset lifecycle. They do not prove a
separate vault PIN is provisioned. This scoped prototype ruling supersedes
shared-PIN reuse here, without editing those ADRs or changing any generated
credential. The desktop PIN and its store stay untouched.

Production integration must reconcile separate vault-PIN seeding, verification,
change/reset and delivery. Do not silently reuse or copy the desktop PIN. Any
new generated credential field follows the generated-secrets playbook. Pending
site-password generation under SERVER-026 is a different operation and does
not authorize PIN provisioning. Vault-PIN replacement/reset revokes stale
authorization and pending grants.

## No second factor

Ruled 2026-08-21: the vault does not use two-factor authentication. The
operator's reasoning, recorded as his: access to an unlocked laptop, combined
with the closed nature of the vault, is protection enough.

The consequence should be stated rather than glossed. With no second factor,
the six-digit PIN is the whole credential protecting vault contents on an
unlocked machine — in the operator's phrasing, **the PIN is the password**, not
a supplementary factor. Nothing else stands between someone already sitting at
that laptop and the vault.

That is precisely why the host-enforced attempt limit below is load-bearing
rather than optional. In a design with a second factor, a weak attempt limiter
is a degraded defense; here it is the only thing converting a ~20-bit secret
into something that cannot be exhausted by someone with the machine in front of
them. It is not a hardening extra to be deferred to a later phase.

## Six digits is about twenty bits

A six-digit PIN has a million values — roughly 20 bits. It is a reasonable
thing to type several times a day and an unreasonable thing to leave
unguarded, so the design buys safety with a guard rather than with entropy.

The guard has four required parts:

- **A strict local attempt limit with escalating lockout.** A small number of
  consecutive wrong PINs, then a delay that grows with each failure, then a
  lockout that takes more than another guess to clear.
- **Enforced by the host agent, never by the extension.** The counter, the
  delay, and the lockout live in `paranoid-credential-agent`. A limit enforced
  in the extension is a limit that an attacker holding the browser simply does
  not run, and section 12 already excludes vault unlock state from the
  extension.
- **No network oracle.** Attempts are checked locally against locally held
  material. Unlocking does not consult the server, so nothing off the laptop
  can count attempts, throttle them, answer them, or be down when the person
  needs their vault.
- **A wrong PIN is indistinguishable to the page and costs the attacker
  nothing but time.** The page learns nothing from a failed unlock — no error,
  no distinguishable timing, no change to the overlay, which reads the same
  before and after. The only price of a wrong guess is the clock, and the only
  party paying it is whoever is guessing.

## Current PIN assumption and future first-use choice

The operator retains pre-generated per-user credentials as the prototype
assumption. Separate vault-PIN provisioning is not implemented by this ruling.
The comparison below is a future provenance choice, not permission to reuse the
desktop PIN or alter its existing reset path.

The operator's framing is the thing to keep in view, because it changes what
the answer has to satisfy: **the PIN is the password, not a second factor.**
With no second factor (above), this value is not a convenience layer over some
stronger credential — it is the credential. A choice that would be perfectly
reasonable for a second factor is not automatically reasonable here.

**Pre-generated**, the current credential assumption, with separate vault-PIN
delivery still to reconcile:

- No weak human choices. Every PIN is drawn the same way and nobody picks a
  birth year, a repeated digit, or the same six digits they use elsewhere.
- Requires a scoped vault-PIN reset path reconciled with PROVISIONER-006.
  The existing desktop reset must not silently reset both credentials.
- But it is a value the person never chose, which they are more likely to write
  down; and it exists in the identity registry, so it is a secret that can leak
  from somewhere other than the person's own memory.

**Person-chosen**:

- Nothing pre-exists to leak. There is no registry copy and no sealed-set copy
  of a value the person picked themselves.
- The person owns it, and a secret someone chose is a secret they are more
  likely to remember without writing down.
- But weak choices become possible, and against a ~20-bit space that already
  depends entirely on the attempt limiter, a predictable choice narrows the
  search dramatically.
- It also has to reconcile with the PROVISIONER-006 lifecycle as it stands,
  which is the authority here: the provisioned value seeds only a **missing**
  PIN file, and an administrator reset can replace it. A person-chosen PIN has
  to define what seeds that file when nothing has been chosen yet, and what an
  administrator reset means when the value was never the administrator's to
  issue.

Any future change to first-use provenance requires an operator decision. The
agent verifies a host-configured separate vault PIN; production seeding and
reset remain an explicit reconciliation task.

## Transitional mechanism: the PIN gates the agent

`rbw` unlocks with a master password, not a PIN. The 2026-09-05 instruction to
assume pre-generated per-user credentials selects Candidate B below for the
foundation: the host verifies the PIN and supplies provisioned backend material.
This is transitional; PROVISIONER-006 still prohibits treating administrator-
readable vault contents as the durable end state.

### Candidate A — earlier alternative, not selected for this increment

`paranoid-credential-agent` keeps the master password encrypted under a key
derived from the PIN through a slow KDF. A correct PIN unwraps it, and `rbw` is
unlocked with it as usual.

For: self-contained, and it asks nothing of `rbw` that `rbw` does not already
do. The lock means the secret is genuinely unreadable, not merely withheld. The
attempt limit and the wrapped material sit in the same process, so the limiter
guards the thing it is supposed to guard.

Against: the wrapped master password is at-rest material whose only protection
is a ~20-bit secret and a KDF cost factor. An attacker who copies that file
attacks it offline, where the agent's attempt limit does not exist and only the
KDF slows them down. It also makes the agent a key-management component, which
the rest of this design deliberately avoided.

### Candidate B — current foundation: PIN gate and provisioned backend

The PIN authorizes the agent's state transition. The host supplies pre-generated
per-user master material through the provisioned backend boundary; the browser
never receives it. Implement and verify that delivery rather than claiming the
existing browser seed is already an rbw integration.

For: this does not add PIN-wrapped master-secret storage or a new master-key
management scheme. The separate vault-PIN verifier and its provisioning still
need protection. The PIN gates a running process, where host attempt limits
apply.

Against: it is a weaker claim. A red padlock then means "the agent refuses" and
not "the secret is unreadable", so an attacker with host access to a running
agent is not stopped by the PIN at all. It also puts more weight on `rbw`'s own
lock state, which the next subsection must reconcile in either case.

Durable custody and a later replacement mechanism remain open. They do not
block Candidate B's foundation. Its padlock reports agent/backend release
state, not confidentiality against an administrator with host access.

## Desktop-bound authorization and accurate status

There is no routine five-minute vault-PIN expiry. Successful PIN verification
lasts until desktop lock. Manual Lock, broker restart, PIN replacement/reset or
lost backend agreement also revoke it, so the next request verifies again.
Per-operation grants and pending records still expire; expiry of one request
does not itself demand another PIN in an otherwise authorized desktop interval.

The production host must observe trusted desktop lock transitions and cancel
in-flight work before release. A missed lock cannot be repaired by a browser
state claim. Backend availability remains a separate check: a failed or locked
backend cannot release a value or be displayed as usable. Routine PIN-session
behavior must not be implemented with a periodic backend timeout that forces
the removed five-minute prompt through another path.

The existing red/closed and green/open indicator follows real host state,
including backend agreement. It never reflects a remembered browser click.
Direct host UI supplies ALLOW / DENY and the first-request PIN field now;
notification integration is optional future work and must preserve this gate.

---

# 14. Full combined scope

The operator-selected combined plan replaces the older login-only scope.
These are epic delivery targets, not claims about the first increment.

| Feature | Combined target |
|---|---|
| Toolbar-click activation | Yes |
| Username + password | Yes |
| Host-native approval dialog | Yes |
| Lock indicator in the desktop top bar, red closed / green open, manual Lock | Yes; no separate Unlock action |
| Indicator on the internet and developer workspaces only | Yes |
| Extension loaded on any other workspace | No |
| Host manifest and agent socket outside those containers | No |
| Instant lock, never asks for the PIN | Yes |
| Separate six-digit vault PIN in first password request's ALLOW / DENY popup after desktop unlock | Yes; repeated only after desktop lock or explicit revocation |
| Host-generated replacement password and recoverable pending state | Yes |
| Second factor on the vault | No |
| Host-enforced unlock attempt limit and escalating lockout | Yes, and load-bearing |
| Routine five-minute vault-PIN expiry | No; desktop lock clears authorization |
| Locked-state "form detected" overlay, top-right | Yes |
| In-field request icon, including the first request before vault authorization | Yes |
| Multiple credential selection | Yes |
| Modern form detection | Yes |
| Two-stage login | Yes |
| Explicitly approved cross-origin identity-provider frame | Yes, exact top/frame policy and document targeting |
| Unapproved or unidentifiable frame | No secret release |
| Automatic fill on page load | No |
| Automatic submit | No |
| Selected-flow capture and host-confirmed save/update | Yes |
| Host generation, registration/reset/change | Yes |
| OTP filling, including segmented controls | Yes |
| Manual single-field selection | Yes |
| User mappings, site rules and localized matching | Yes |
| Credit cards / identity fields | No |
| Browser credential cache | No |
| Clipboard use | No |
| TOTP generation | Separate subsystem |
| Passkeys | Separate project |

The semantic rule should be:

> **A password can enter Chromium only as the result of a fresh, origin-bound, user-approved request.**

Passive locked detection discloses only that a form was detected. An explicit
credential request can open the host gate and ask for the separate vault PIN.

The [combined plan](PLAN-chrome-combined.md) defines operation constraints,
the full 88-row corpus, implementation boundaries and acceptance.

---

# 15. Implementation path

Follow the child dependencies in epic `dpl-8gdn` and the
[combined plan](PLAN-chrome-combined.md). Contracts, corpus and documentation
can proceed independently; browser/core and host work join at the approved
protocol. These stages explain those boundaries, not a separate work order.

## Phase 1 — prove the host boundary

Build:

```text
paranoid-credential-agent
        +
Native Messaging shim
        +
rbw integration
        +
trusted host approval dialog
```

Initially the browser extension can be extremely simple.

The goal is to validate:

```text
browser request
→ metadata lookup
→ host approval
→ rbw extraction
→ one-shot secret response
```

The lock belongs to this phase, because it is host state. Also build:

```text
desktop lock state + manual/restart/reset revocation
        +
separate six-digit vault PIN in request approval popup
        +
attempt limiter and escalating lockout
        +
credential request / manual Lock / query-state RPC
```

Use section 13's transitional provisioned-credential mechanism and a separate
host-configured vault-PIN verifier. Long-term custody does not block the source
increment. No generated credentials change here; production vault-PIN seeding,
delivery and reset reconciliation remain required before installation.

The indicator itself is host shell work in this phase rather than extension
work, following the `custom/hpe-bluetooth` module pattern, including its
restriction to the internet and developer workspaces.

## Phase 2 — connect the combined browser engine

Connect the shared classifier, Chrome adapter, dynamic roots and reentrant-
aware filler to the host protocol. Include manual-field operations and exact
document/frame policy. No fork or KeePassXC protocol emulation is required.

The browser-side lock affordances from section 9 land here, since they are
content-script and extension work:

- the locked-state overlay, top-right, with its exact message;
- the in-field icon, in a closed shadow root, as a second entry point into the
  existing flow.

The indicator is not in this list. It is host shell work in Phase 1, because
the top-bar ruling puts it outside the browser entirely.

Workspace scoping belongs to this phase too, and its two halves go to different
places. Confining the native-messaging manifest and the agent socket to the
internet and developer containers is container work alongside Phase 1, and it
is the part the guarantee rests on. Adding extension policy is browser
configuration work here, and it is
tidiness rather than the boundary.

Verify both browser-visible availability and the structural boundary in the
actual roles: no unauthorized profile can reach a manifest/socket endpoint.
Host-shell or policy checks alone do not prove the intended browser surface.

## Phase 3 — complete combined operations and compatibility

Implement host-generated registration/reset/change flows, OTP and segmented
controls, selected-flow capture, pending recovery and confirmed save/update.
Complete mappings, site rules and localized data with positive and negative
fixtures. These are required, not later options. Use the completed research
and its full 88-row corpus; do not repeat the upstream census.

Useful test classes include:

- normal HTML forms;
- React;
- Vue;
- Angular;
- Shadow DOM;
- dynamically generated password fields;
- username-first workflows;
- multiple login forms;
- modal login dialogs;
- iframes;
- cross-origin iframes;
- password managers deliberately disabled by site code;
- OTP pages.

---

# 16. Prototype boundary

Start with synthetic credentials through the same contracts the host adapter
will use. Prove origin/frame/document checks, role separation, expiry, denial,
replay rejection and cancellation before real-secret testing. The previous
KeePassXC-emulation prototype is not the selected implementation path.

---

# 17. Recommended end state

The preferred architecture is:

```text
┌───────────────────────────────────────────────┐
│ Chromium compartment                         │
│                                               │
│  Chromium                                     │
│    └── smart-autofill extension               │
│           ├── form discovery                  │
│           ├── fill planning                   │
│           └── field insertion                 │
│                                               │
│  credential-nmh                              │
└───────────────────┬───────────────────────────┘
                    │
                    │ narrow authenticated
                    │ local IPC
                    ▼
┌───────────────────────────────────────────────┐
│ Host                                          │
│                                               │
│  paranoid-credential-agent                    │
│       ├── request validation                  │
│       ├── origin policy                       │
│       ├── credential metadata matching        │
│       ├── trusted approval UI                 │
│       ├── request nonce / timeout handling    │
│       └── rbw                                 │
│                                               │
│                   ↓                           │
│              Bitwarden vault                  │
└───────────────────────────────────────────────┘
```

The central separation is:

```text
Browser:
    knows pages

Host:
    knows secrets
```

The browser receives a credential only for one specific, fresh, user-approved fill operation.

---

# 18. Recommendation

Implement the [combined plan](PLAN-chrome-combined.md): browser-independent
core, Chrome adapter and host-owned credential policy. Keep `rbw` behind the
host broker, including generation, recoverable pending state and confirmed
save/update. The interaction remains:

> **A browser asks the host for permission to perform one specific credential-fill operation.**

That gives the browser the smart autofill functionality we need while keeping credential authority, extraction, and user authorization outside Chromium.

---

# References

- Chrome Native Messaging:
  https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging

- KeePassXC-Browser:
  https://github.com/keepassxreboot/keepassxc-browser

- KeePassXC Getting Started / browser integration:
  https://keepassxc.org/docs/KeePassXC_GettingStarted

- Bitwarden browser client:
  https://github.com/bitwarden/clients

- Bitwarden autofill insertion service:
  https://github.com/bitwarden/clients/blob/main/apps/browser/src/autofill/services/insert-autofill-content.service.ts

- rbw:
  https://github.com/doy/rbw
