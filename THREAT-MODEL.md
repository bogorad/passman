# Passsman threat model and permissions

Scope: the Chrome/Chromium source increment described in
[IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md). This is an implementation
threat model, not a security audit or installed-session acceptance. The
[combined plan](PLAN-chrome-combined.md) records the latest scoped operator
ruling. Binding ADRs retain their deployed/provisioning authority; they have
not been edited for the separate vault PIN.

## Assets and trust boundaries

Protect vault/master credentials, PINs, selected account secrets, pending new
passwords and private account metadata. Host authority owns credential custody,
matching, approval, generation and save/update. The browser has no vault or
credential cache. The temporary provisioned-credential backend does not protect
personal vault contents against an administrator who already holds the master
material; PROVISIONER-006 explicitly calls that posture transitional.

| Boundary | Implemented control | Limit |
| --- | --- | --- |
| Page → content code | [Collector](src/detector/collector.ts) uses bounded metadata and emptiness, not values, for classification. [Filler](src/fill/index.ts) rechecks roles, group, ownership, editability and exposure. | Page DOM, labels, layout and event handlers remain hostile. Heuristics do not authenticate a site. |
| Content → worker | [Frame registry](src/chrome/frames.ts) checks extension sender, browser tab/frame/document identity, origins and private context. [Worker](src/extension/background.ts) validates messages and selects one recipient. | A compromised browser/extension can misreport its context. The host cannot independently attest its DOM. |
| Worker → native broker | Fixed native host name, bounded validated messages, exact association, host-owned room principal and opaque one-use authorization. [Broker](native/broker.go) approves before extracting and rechecks lock/item state. | Native manifest and protected endpoint installation are still required. A native allowlist alone does not authenticate arbitrary local processes. |
| Room bridge → host | [Linux peer policy](native/peer_linux.go) checks peer credentials, configured executable and cgroup boundary; [bridge](native/cmd/passsman-bridge/main.go) reads protected configuration and verifies its socket peer. | Source policy tests do not prove real namespace, mount, executable or profile isolation. |
| Approved operation → page field | Exact handles and direct document delivery, expiring prepared state, replay prevention and rechecks around focus/setters/events. Partial writes stop further unapproved work. | A written value is readable by that site's scripts. There is no atomic DOM rollback or guaranteed JavaScript zeroization. |

The inline closed shadow root provides encapsulation. Page-controlled layout
can imitate or cover the UI; it cannot replace host approval. Neither `isTrusted`
on a click, HTTPS, a valid autocomplete token nor a high role score establishes
credential authority.

Top and recipient frame origins are separate. Host approval of both origins is
necessary for a cross-origin fill, and the filler also requires current frame
exposure proof. Opaque/related-origin contexts currently abstain. Missing proof
must be completed as part of the agreed approved-frame feature, not bypassed.

## Secret and lifecycle handling

- Operator ruling, 2026-09-05: a separate six-digit vault PIN appears inside
  the first credential request's host **ALLOW / DENY** popup after desktop
  unlock. Later requests still require approval, without PIN, until desktop
  lock. There is no separate Unlock action or routine five-minute PIN expiry.
  Direct host UI is current; notification integration is optional future work.
- The native protocol carries no PIN, executable path, shell command, socket
  choice or caller-supplied approval flag. The vault verifier receives PIN bytes
  through the host boundary. It must not reuse the desktop PIN store. Separate
  protected verifier provisioning and the combined host prompt need final
  integration evidence; existing desktop verification remains unchanged.
- Trusted desktop lock clears vault authorization and cancels pending work.
  Manual Lock, restart, vault-PIN replacement/reset and lost backend agreement
  also revoke it. The next request then verifies again. These revocations are
  distinct from routine PIN expiry. Short operation grants and pending-record
  lifetimes remain enforced. One broker and its persistent attempt store serve
  both allowed room endpoints. Correct PIN verification never replaces a
  request's ALLOW / DENY decision.
- Production desktop-session lock wiring remains incomplete. A browser claim
  about the desktop cannot authorize the session. The host must observe actual
  lock transitions. The interactive test host's `--listen` mode observes the
  outer host lock records and authenticates bridge UID/executable/cgroup; a
  missing or invalid runtime directory denies access. Either lock record,
  including a stale record, means locked. These source and focused socket
  checks do not establish production desktop wiring or complete live lock proof.
- Worker/native disconnect and navigation require fresh association/context
  and approval. Grants and secret values are not persisted for replay. Display
  polling does not replace the host's check before release.
- The [flow component](src/flows/index.ts) validates only a selected capture,
  keeps temporary values during immediate transfer, and rejects OTP/recovery
  roles as saved passwords. Native pending storage now encrypts snapshots with
  AES-GCM, binds principal/context/item revision/operation, expires and
  tombstones records, and clears terminal values. `PendingService` requires
  fresh host authorization, host confirmation and a durable committing state
  before a writer call. Production key delivery, generator/writer composition
  and the host-only recovery UI remain uninstalled integration work.
- Mappings store only bounded reviewed selectors, fingerprints and scope.
  Normal profiles use local extension storage; private-context mappings use
  session storage. These records still reveal site choices, so they are private
  metadata. They cannot widen credential-origin authority or override role and
  visibility constraints.
- No remote inference, telemetry endpoint, executable rule download, generic
  page-world credential bridge, clipboard fallback or automatic submission is
  part of the current package.

PROVISIONER-006 and HP-ELITE-007 still describe the shared PIN in the deployed
system. The new Passsman rule does not change that system's generated values,
schema, desktop verifier or reset path. Production vault-PIN seeding,
change/reset and delivery need explicit reconciliation under the generated-
secrets playbook. Pre-generated per-user credentials remain the current
assumption. No new master-password custody guarantee follows from PIN separation.

## Current Chrome permissions

The [manifest](packaging/manifest.json) is the source of truth. It currently
declares Chrome 106 or later, split incognito context and these permissions:

| Permission or declaration | Purpose and review boundary |
| --- | --- |
| HTTP(S) host access and `all_frames` content scripts | Always-on form detection, including the locked message, in permitted pages/frames. This is broad page access; `activeTab` alone cannot provide it. Discovery grants no secret-release authority. |
| `nativeMessaging` | Connect to the fixed `com.kx71.passsman` host. No localhost service fallback. |
| `webNavigation` | Read current frame/document identity and invalidate on navigation or route change. |
| `activeTab` | Declared for explicit toolbar interaction. Broad HTTP(S) host access overlaps it; review whether it is still needed before final packaging. |
| `storage` | Confirmed non-secret mappings only. No vault values, PINs, unlock material, grants or page HTML. |
| Extension-page CSP | Local scripts only, no objects, no base-URL replacement. There are no web-accessible resources in the current manifest. |

The extension has no role authority by itself. Chrome and Chromium installation
must be confined to Internet and Developer, with matching native manifests and
endpoints. Never install the synthetic fixture native host as a normal backend.
The host bar must remain host-owned. Actual room denial, private-profile
separation, trusted prompts, reset/lock behavior, installed pending-key custody
and complete operation coverage remain required browser/session acceptance
surfaces.
