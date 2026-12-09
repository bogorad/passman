# Passman design

This is the version 1 target for desktop Google Chrome. The
[implementation status](implementation-status.md) records current source and
remaining work. This design is not installation or runtime proof.

The binding decisions are [host ownership](adr/host-owns-the-vault.md),
[vault states and PIN](adr/vault-states-and-pin.md),
[the vault explorer](adr/vault-explorer.md), [Ask Jev](adr/ask-jev.md), and
[deferred password generation](adr/password-generation.md).

Version 1 fills saved usernames and passwords for login, password-only
reauthentication, and identifier-first login.
It also fills a one-time code field when the user picks it (see
[OTP mode](#otp-mode)). Generation and save, save/update of typed credentials,
a code fill on page load, and passkeys are outside version 1. Detection still
distinguishes those roles.

## User interaction

The toolbar button opens the matching identity list. The in-field button is
removed for now. Beads issue `passman-diu` tracks bringing it back.
Each row shows the item name exactly as `rbw list --raw` returns it in
`.name`. That output has no password. Passman does not change the name.
The Chrome list and its toolbar count omit items that have neither a username
nor a password.
Beads issue `passman-466` tracks later support for passkey-only items.

An item matches when one of its saved URIs matches the recipient frame URL by
the Bitwarden match type of that URI (Base domain, Host, Starts with, Exact,
regular expression, Never). A URI with no match type uses the default, Base
domain. Only `http` and `https` URIs can match. For Base domain and Host, the
scheme must be the same, or the saved URI is `http` and the frame is `https`
(upgrade). A saved `https` URI never matches an `http` frame. The broker keeps a match index
in memory: ID, name, user name, folder, custom field names, flags that tell if
the item has TOTP, a username and a password, and each URI with
its match type. It never holds a password, notes, a TOTP secret, a passkey, or
a custom field value. The index comes from `rbw list --raw` and one
`rbw get --raw -- <id>` for each Login item with URIs (at most 4 at once, in the
background). The broker never reads the content of the `rbw` cache file. It
deletes the index when `rbw` locks and on suspend or hibernate, and builds it
again when the cache file changes (size, modification time, identity).
A release reads the username and password with one `rbw get --raw -- <id>`; an
empty value gives `no-username` or `no-password`. With Base domain, every subdomain of the
registrable domain sees the item name in the list. The Dux popup shows the
exact host before a fill.

The broker sends matching names only while `rbw` is unlocked. It excludes an
item with neither a username nor a password from `native-match` and
`native-count`. An item that has only one value stays in the list and gives
`no-username` or `no-password` when that value is needed.
Otherwise, the list shows “Vault locked — click the Passman icon in the Dux
bar”.

Passive lookup gets a count only. For each tab, the worker sends
`native-count` with the registered top-frame context when the tab becomes
active, when the top frame registers or changes, and when the vault status
changes. The broker returns a number and no names or IDs. The toolbar badge
shows the number (`99+` above 99), nothing for 0, and `!` when the vault is
locked. Names come only after a click (`native-match`).
The broker answers from the match index. It sees each top frame URL that the
user visits, without the fragment. It uses the URL for that one request. It does
not log or store it. The count also shows in private windows.

### Vault state push

The broker sends `native-state` to every associated session when the lock or
PIN state changes. The worker keeps this state. On a change the worker updates
the badge at once and tells an open popup. The popup shows the locked line when
locked. It shows “Dux will ask for your vault PIN.” under the list when the PIN
is needed. No page reload is needed.

### OTP mode

The toolbar popup enters OTP mode when the selected group has flow
`otp-challenge` and is fillable. There is no in-page control and no fill on page
load. The list shows only items with `hasTotp`. Each row reads “Fill one-time
code — <name>”. The item of the last approved login fill in this tab goes
first. The worker keeps `{tabId → itemId, time}` in memory for 10 minutes and
drops it when the tab closes. It records the item after a login fill reports
`filled` or `partial` and wrote the password handle. With no `hasTotp` item the
list shows “No saved login with a one-time code for this site.” When the group
has the flag `delivered`, the list adds “This page may expect a code from SMS or
e-mail.” A pick runs the normal approve, release and commit path with plan
operation `otp`. The broker decides whether Dux prompts or uses the
continuation. In OTP mode the badge shows the number of `hasTotp` items.

Fixed copy. A release with code `locked` shows “Approval ended (sleep or broker
restart). Select the login again.” Code `no-totp` shows “This login has no
one-time code.”

When the Dux explorer opens, the broker asks the extension for the active tab
URL without its fragment. The extension answers only for the last-focused
normal window. The broker applies the Bitwarden match rule to that URL and
sends every explorer item to Dux. It marks the matches with `hintMatch`.
Dux shows the host of that origin in a site chip. While the chip is on, Dux
shows only the matches. When the user removes the chip, Dux shows all items
from the same list. The broker uses the URL for that request only.

Selection sends an item ID, validated context, and a plan without values to the
Go broker. It checks the request and asks Dux Shell for a popup from its Passman
icon. The popup shows the item name and site, plus both origins for embedded
login. It asks for the separate six-digit vault PIN when yellow. The broker
checks the PIN and attempt limit. After Approve, it reads with `rbw` and the
extension fills once without submission. See the [interaction guide](../README.md).

Every fill needs approval, including a single match, green state, or username-only
step. Chrome selection starts the request. The Dux popup
grants approval. An absent Dux plugin causes immediate refusal with a clear
extension message.

The Dux popup is the trusted approval surface.

### Ask Jev

Some pages use markup that no general rule reads safely. The toolbar popup then
shows an **Ask Jev** button for a frame that has at least one editable input
and no fillable group, or a fillable group with no username field. Only the
toolbar popup has it. A click is the only trigger. See the
[ADR](adr/ask-jev.md).

1. The content script builds a payload of the visible, editable inputs of that
   frame (at most 32). It takes them from the lowest ancestor of the password that
   holds a submit control with text, or from the whole frame. For each input it
   sends the index, tag, `type`, `name`, `id`, `autocomplete`, placeholder, ARIA
   label, the label text, whether it is in the password container, and flags for
   search and captcha inputs. It also sends the container title and the text of
   the submit control. The submit text comes from a `type=submit` control, else a
   `<button>` with no type, else an element with `role=button`. An icon-only
   control has no text and is skipped. Label text never comes from inside a link,
   a button or a heading. The payload has no value, no URL and no site name. The
   element handles stay in the content script.
2. The worker sends it to the broker (`native-ask-jev`). The broker holds the key
   and asks Jev. Chrome never gets the key.
3. The answer is a username input number and a password input number, or none.
   The broker accepts a choice only with a confidence of 0.8 or more and an index
   that it sent. A password choice must be `type=password`. A search, captcha,
   hidden or disabled input never gets a role. A "sign-in form" probability is
   shown, never used as a check.
4. The popup shows "Jev: field N = username, field M = password". The page shows
   a visible mark on each chosen field.
5. The content script turns the roles into rules of the same format as a saved
   mapping. A rule is kept only when its selector finds exactly the chosen
   element. The rules apply to this document, so the form is a sign-in form to
   fill. A rule that assigns an identifier (and optionally a current password)
   to visible, editable fields makes the group fillable in the toolbar popup
   even when context words alone gave `non-authentication`: the popup then
   lists the matching logins for that frame. Hard blocks still win: a search,
   captcha, hidden or disabled field never gets a value. The user picks a
   login, Dux asks for approval ("Field roles from Jev."), and the fill goes
   the normal way.
6. After a complete fill that used these rules, the worker saves them through the
   broker as field mappings. It asks no question. A rule has the page path as its
   scope and its ID depends on origin, frame, path and role, so a new answer
   replaces the old rule. A rule for the root path `/` is not saved: it would
   apply to every page of the site. Next time the detector uses the mapping, and
   Jev is not asked again.

A network error, a timeout (10 s), a low confidence or a failed check gives
"Jev not available" or "Jev found no login fields". Nothing is sent again on
its own.

## Vault state

The [vault-state ADR](adr/vault-states-and-pin.md) defines icon colors and
clicks. The broker checks `rbw unlocked` and uses only its return code. Non-zero
means red. Clicking red runs `rbw unlock` with its graphical dialog. The broker
checks the state before each vault read, at least every 2 s while a Dux or
extension session is open, and when Dux sends `refresh`. It pushes each change
to Dux with `vault` and to the extension sessions with `native-state`. `rbw`
owns its backend lock timeout. The broker never runs `rbw lock` or `rbw unlock`.

The broker checks a stored verifier and never stores the PIN. The entered PIN
passes only through Dux and the broker. Chrome receives no PIN or verifier.
PIN authorization is a flag in broker memory.

PIN authorization expires only on suspend, hibernate, or broker restart.
The broker holds a `logind` delay inhibitor lock. On `PrepareForSleep` it
expires the PIN, cancels pending approvals and grants, and tells Dux. It
refuses PIN approval (`sleep-watch-unavailable`) until it holds the lock, and
while the watcher is down. The watcher restarts with a 1 s to 60 s backoff.
Screen lock and idle time do not expire PIN authorization. A locked backend
prevents matching and release.

The strict attempt limit is on disk and shared by all connections. Record an
attempt before verification. Invalid or unwritable state prevents verification.
Denial uses no attempt. Restart preserves the limit. PIN creation, change,
and reset remain in [open decisions](open-decisions.md).
There is no second factor.

## Components and trust

| Component | Responsibility |
| --- | --- |
| Detector | Observe semantics and groups. Classify roles and flows. Assign targets. |
| Chrome adapter | Establish context, track documents/roots, and target recipients. |
| Content filler | Retain targets and check each approved write. |
| Extension worker | Validate senders, coordinate requests, and cancel stale work. |
| Relay (`passsman-bridge`) | Check the extension origin. Copy frames between Chrome and `native.sock`. |
| Broker native handler | Validate frames and return bounded responses. |
| Go broker | Own matching, origins, PIN, attempts, approval, grants, and `rbw`. |
| Dux plugin ([`dux/`](../dux/README.md)) | Show state, popup, and explorer. Return the answer and PIN on `dux.sock`. |

The Go broker is a systemd user service and the vault authority. It has two
sockets under `%t/passman/`, from two socket units: `native.sock` for the
relay and `dux.sock` for the Dux plugin. Chrome starts only the relay,
`passsman-bridge`. The relay checks the extension origin argument against
`/etc/passsman/native-bridge.json`, connects to `native.sock`, and copies
bounded frames. It has no vault, PIN, or matching logic. The broker accepts a
relay peer only with the same UID and the configured relay executable.

Dux never runs `rbw get`. For a fill, Dux receives no login or password. The
broker releases only one operation's approved fields to Chrome. No vault
database or other-site values reach Chrome. In the explorer, Dux receives item
metadata (name, username, folder, URIs). It receives one password only when
the user picks Reveal. A sensitive Copy runs in the broker, so the value does
not enter Dux. See the [vault explorer ADR](adr/vault-explorer.md). Credentials do not enter browser storage
The user can also edit a Login or Secure Note from Dux. `edit-open` returns the
non-secret form; the broker keeps the full item for the session only. The user
changes parts in a form that follows the original Bitwarden edit screen,
confirms a summary, and the broker asks for the same approval as a fill. The
broker re-reads the item, refuses a stale `revisionDate` with `conflict`,
applies only the changes and writes with `rbw item edit`. See the
[vault-edit ADR](adr/vault-edit.md)., attributes, clipboard,
or durable queues. Keep item names in memory for the current
site. Only reviewed mapping metadata can persist.

After a login fill of an item with TOTP, the extension reports the result to
the broker (`native-filled`). When the status is `filled`, or `partial` with the
password handle among the written handles, the broker runs `rbw code -- <id>`.
It checks that the output is 6 to 10 digits. It copies the code to the
clipboard itself with `wl-copy`. The value goes on standard input, never in
argv or env. The clear time is from the last Dux `hello` or `settings`. Dux
receives only a `notice` `totp-copied` with the clear time, never the code. If
`rbw code` fails or the clipboard write fails, the broker logs one line and
sends a `notice` `totp-failed`. Chrome never gets the code and no page field is
filled with it.

The same fill saves a one-time code continuation for each (session, tabId). It
is valid for 120 s and one use, only while the PIN epoch is the same. An `otp`
fill uses the continuation when the session, tabId, itemId and epoch all match
and it is unused and not expired. The broker then approves with no Dux prompt
and sends a `notice` `otp-continued`. Otherwise it sends a Dux `prompt` with
`otp:true`. An `otp` fill does not create a continuation and does not copy to
the clipboard.

Version 1 trusts all programs of the desktop user. They can act as the Dux
peer and approve fills. They can already read an unlocked `rbw`. Issue
`passman-9f0` tracks a dedicated Dux systemd unit and peer-cgroup checks.
That protection is outside the version 1 trust claim.

The broker cannot attest the DOM. Chrome and the approved page can read filled
values. Drop references promptly. JavaScript cannot guarantee zeroization.
Cancellation cannot retract delivered values.

## Form detection and classification

Use one browser-independent core and a thin Chrome adapter. Keep observation,
classification, authorization, and insertion separate.
The [detector](../extension/src/detector/index.ts) records emptiness and semantics without
values. It sends no field values, HTML, or arbitrary page text to the broker.

Parse ordered `autocomplete` tokens with validity, section, detail, and
WebAuthn context. Malformed tokens are weak hints. Combine them with native
labels, tree-scoped ARIA, identifiers, headings, submitter text, input type,
and reviewed localized terms. Keep explainable evidence codes.

Row label: when a field has no native or ARIA label, use the text of the
previous `td` or `th` in the same table row. That cell must hold no form
control. Cut the text at 128 characters. Skip rows in `thead`, and skip a
field whose own cell holds another visible control. This is a separate
evidence source (`row-label`, weight 25). Do not use a lone text input before
a password as a username. Search and captcha boxes would match it.

Compound names: join the normalized `id` and `name`, and drop digits and
separators. The joined name is a username when it ENDS with `user`, `usr`,
`member`, `login`, `logon`, `nick`, `uname`, or `usuario`, with an optional
`name` or `id`. It is an email field when it ends with `mail`, `email`, or
`correo`. No role comes from this rule when the joined name holds `new`,
`confirm`, `repeat`, `retype`, `first`, `last`, `full`, `given`, `family`,
`display`, `real`, `search`, `captcha`, or `remember`. This is identifier
evidence with the same weight as other `id` and `name` evidence (25), one vote
per source. Match the end of the joined name, not single words. Word matching
made `user_phone`, `member_since`, and `remember_login` usernames.

Identifier tie: a field can score the same for `username` and `email-identifier`
(for example `id=login` and `name` with text "Эл. почта"). Both fill from the
one vault username. So when both scores are 25 or more and the gap is under 10,
give the field the `username` role (code `identifier-tie`). Do not do this when
another role is close or a stronger role rule already applied (search, OTP,
PIN, recovery, new password, masked control). Hint-only evidence (weight 10)
cannot reach the threshold. In those cases, abstain as before.

One-control wrappers: when an ownerless field sits inside a `fieldset`,
`section`, or `[role=group]` that holds no other visible control or button, skip
that wrapper and climb. The 6-level limit stays. Frameworks such as React Native
Web wrap each input in its own `fieldset`. A wrapper with a second control or a
button is still a group. Group context also reads the text of `[role=button]`
elements (128 characters), like a submit button, so a `div` "ENTRAR" counts as
a login word.

Submit context: for `<input type="submit">`, `<button type="submit">` (and
`<button>` with no type), and `[role="button"]` inside the group, the context
text is the accessible name in this order: `value` (input only) or own text
(button), then `aria-label`, then the joined text of the elements that
`aria-labelledby` references (same document or same shadow root, at most 8),
then `title`. Each name is capped at 128 characters. The value of a non-submit
control is never read.

Nearby heading: when the container holds no `h1`–`h4`/`legend`, group context
adds the text of the nearest heading (`h1`–`h4`) that comes before the
container in document order, inside the closest ancestor of the container that
is at most 3 levels up and holds no other form. At most one heading, capped at
128 characters. A heading inside another form never counts.

Word boundaries: JavaScript `\b` is ASCII only. It never matches next to
Cyrillic or accented letters. Match whole words with the Unicode lookarounds
`(?<![\p{L}\p{N}])` and `(?![\p{L}\p{N}])` and the `u` flag. Do not use `\b`
on any word that can hold non-ASCII letters. Form words in English, Russian,
and Spanish use this match.

Vocabulary policy: add a localized phrase only with its own positive and
negative example in `LOCALIZED_PATTERNS`. Match whole phrases. Do not add bare
first-name words such as Russian `имя`. They name a person, not an account.
Advisory TypeSafe (Jev) checks gave weak signals for some phrases (for
example `пользователь`, `ник`). The fixtures decide. Weak phrases still need
login context in the group to produce a fill.

Use native `.form` ownership, including external controls. Split large forms
into bounded semantic groups and preserve autocomplete sections. Group ownerless
controls by local structure. Do not use document-wide score maxima.

Keep role scores, flow hypotheses, and credential need separate. Distinguish
identifiers, current/new passwords, confirmations, OTP, PINs, recovery codes,
payment codes, and non-login controls. Masking alone is insufficient.
Conflicts, unsupported controls, incomplete collection, and ties cause abstention.

Mixed heading: one text that names both sign-in and create-account (for
example the heading "Sign in or create account") does not block sign-in when
the fields show a sign-in step: one visible identifier and no visible
new-password or confirmation field. With no visible password that step is
`identifier-first` and a list fill writes only the identifier; with a visible
current password it is a login. Login and registration words in separate
elements (a sign-in heading plus a create-account button) are not a mixed
heading and stay contradictory. Only visible, editable fields count toward a
flow: a password input that is not visible neither counts nor gets a value,
and hidden inputs and non-editable controls such as a country-code `select`
do not change the flow. A real registration form (identifier, new password
and confirmation under a create-account heading) stays `registration`, and a
search box alone is never made fillable by context words.

Login-name identifiers: an `id` or `name` counts as a sign-in identifier, even
when the page text has no login word, only when it is `login`/`logon`/`signin`
combined with `name` or `id` in either order, or exactly `username`, `userid`,
`loginid` or `userloginid` as whole tokens. The code is `identifier-login-name`.
Examples are `userLoginId`, `loginName` and `username`. A bare `user` suffix
such as `inviteUser`, `assignUser` or `filterByUser` does not count. The
compound negative words still veto it. This feature is a toolbar-list candidate
only: auto-fill also needs a login or identity word in the group context.

Identity-check words: the login context also accepts whole phrases that a
two-step sign-in uses without the word "login". Spanish: "verifica tu
identidad", "identifícate", "accede", "acceso". English: "verify your
identity", "continue". German: "weiter", "anmelden". French: "continuer",
"connexion". Add each phrase with its own positive and negative fixture under
the vocabulary policy.

Lone identifier: one group with exactly one visible, editable text, email or
tel field and a submit control is `identifier-first` when the field has
identifier evidence, or when the broker reports saved logins for the frame URL.
It stays `non-authentication` when the group text holds a negative word:
search, newsletter, subscribe, coupon, promo, captcha, OTP, verification code,
register or create account. The worker passes the saved-login match fact to the
detector. The detector never calls the broker.

Floating labels: a wrapper inside the control's own visible label can hold
`opacity: 0` until focus or a filled class. The collector and the filler ignore
that opacity only for an ancestor strictly inside a shown `element.labels` entry
that is itself visible and not transparent. Any other transparent ancestor
still hides the control. The honeypot test stays blocked.

Focus or explicit selection chooses one local group. Multiple plausible groups
need user selection. Bound assignment within that group. Saved passwords target
only current-password fields. Recognition of a deferred role enables no fill.

Identifier-first continuation retains only selected-item metadata scoped to
tab, profile/private context, origins, document lineage, and operation lifetime.
Rediscover the next group. Account changes or unrelated navigation cancel it.
Each fill step needs fresh Dux approval.

## Documents, frames, and lifecycle

The [Chrome adapter](../extension/src/chrome/index.ts) registers active frames from runtime
sender data, navigation lookups, and tab state. Bind tab/frame IDs, document ID,
registration nonce, navigation epoch, top/recipient origins, and private context.
Page messages and DOM URLs cannot supply this authority.

Top navigation invalidates child recipients. Frame navigation, route change,
removal, tab closure, permission loss, native disconnect, and worker restart
cancel affected grants. Register listeners before asynchronous setup. Restart
retains no grants or values. Restored pages register again.

Track documents and roots with weak handles and revisions. Retire handles on
node, root, ancestry, owner, or removal/reinsertion changes. Watch relevant
attributes, labels, ARIA/group text, visibility ancestors, slots, and controls.
Drain mutations before using a target or revision.

An attribute change counts only when it is a net change of the whole batch of
mutation records. A framework can write an attribute and write it back inside one
batch (a React input sets `name=""` and then removes `name` on each input event).
The lifecycle compares the current value with the value from before the batch, not
with the old value of each record. For the text attributes `placeholder`, `title`
and `aria-label`, an empty value and a missing attribute are equal. State
attributes (`disabled`, `hidden`, `inert`, `readonly`, `required`, `type`, `name`,
`autocomplete`, `form`) are compared exactly. A real change still cancels the fill,
except a `disabled` change on a submit-like control (a native `button`, an `input`
of type submit, image, button or reset, or a `[role=button]` element that is not a
fieldset or a form field): it only causes a rescan, because a site toggles its submit
control while the user types and that control is never a fill target. `aria-disabled`
is not observed, so it never cancels a fill.

A structural change cancels a fill: a new or removed field, control or landmark, a
wrapper that holds one, a shadow host, or text that an `aria-labelledby` reference
names. The structure set is `input`, `textarea`, `select`, `option`, `button`,
`form`, `label`, `fieldset`, `legend`, `h1`–`h6`, `iframe`, `canvas[aria-label]`,
`[contenteditable]`, `[role=textbox]`, `[role=button]`, `[role=form]`,
`[role=group]` and `[role=dialog]`. Message
text and decoration inside a form do not cancel: a validation message span, its
`id` or `aria-describedby`, an `aria-describedby` on a field (the detector never
reads it), and child or text changes in those nodes only cause a rescan. This is
safe because `validateTargets` rechecks identity, form owner, root, submitters,
role, editability, flow, exposure and value live before every focus, write and
event. Gigya rewrites its required-field text on each blur and change; treating
that as relevant stopped a prepared fill on carrefour.es.

Use bounded discovery slices, hydration revisits, and focus repair. Clean up
detached roots, listeners, timers, and targets. Closed-root access needs the
Chrome capability adapter. Inspection failure produces unavailable or abstained.

Cross-origin login needs exact top and recipient approval. Deliver directly
to that document/frame. Require field visibility and frame-exposure proof.
Opaque, sandboxed, `about:blank`, and `srcdoc` frames need reliable browser
identity and explicit policy. Otherwise, abstain. No all-frame value broadcast
or permission from an iframe's DOM `src` is allowed.

## Guarded one-time fill

The [filler](../extension/src/fill/index.ts) prepares a value-free plan. It binds document,
group/revision, operation ID, plan digest, role/source assignments, live handles,
and overwrite policy with `submit: false`. A local opaque preparation token
retains the targets. A serialized plan cannot recreate it.

1. Retain targets and the baseline for user edits. A list fill, started from
   the Passman list and approved in Dux, replaces existing values. A saved
   mapping keeps existing values unless the user chooses to replace them. The
   Dux overwrite warning is set only when a target field already has a value.
2. Obtain Dux approval. The broker creates a short-lived, one-use grant.
3. Revalidate before release. A changed plan needs fresh approval.
4. The broker rechecks context, item revision, backend/PIN state, and
   cancellation. Reserve release authority before `rbw` reads.
5. Deliver values only for approved handles. Reject missing/extra values and
   role mismatches.
6. Reserve locally before focus or writes. Recheck identity, group, owner, role,
   eligibility, visibility, edits, grant, and expiry around every focus, setter,
   event, and asynchronous boundary.

Use the owner-realm native setter, then `input` and `change`. Test any added
event. Never set the value attribute, substitute a selector match, trim a
secret, or truncate it to fit.

A class or style change does not cancel a fill. Page scripts change classes
on focus (floating labels, show and hide toggles). The filler checks exposure,
identity, owner, and value live before each focus and write. A target that a
class or style change hides stops the next write. A write of an attribute
value that is already set, or a change that the same batch undoes, is ignored. A change of `hidden`, `inert`, or any
other watched attribute still cancels the fill.

Overwrite needs explicit approval and a stable baseline. The Dux approval of a
list fill is that approval. A changed target stops
the next write. Return `filled`, `abstained`, `cancelled`, or `partial`, with
completed handles. A partial result claims no rollback. Consume the grant and
clear references on each terminal path. DOM writes do not prove login success.

## Public values and identifier-only fill

An identifier-only step has an identifier field and no visible password. A
pick in the toolbar list does not ask Dux for approval. The worker sends
`native-release-identifier` with the context, the frame URL without its
fragment and the item ID. The broker checks the session, the frame URL match
rule and the username. It replies `native-identifier` with the username only.
It returns the username from the `rbw list --raw` metadata that the match index
already holds, so it never runs `rbw get --raw` and items that would ask for a
reprompt still work. It never releases a password or a one-time code on this
path. It needs no grant, no Dux prompt and no PIN. It limits the releases to 30
for each session in one minute and answers `rate-limited` beyond that. The
popup shows "Username filled." The password page then works as before, and its
pick asks Dux for approval. A full form with a username and a password keeps
one Dux approval for the fill of both fields.

Auto-fill is stricter than the toolbar list. The list can show an identifier
step that has a lone identifier and saved-login matches. Auto-fill runs only
when the step shows real login evidence: a login or identity word in the group
context, an autocomplete token `username`, `email` or `webauthn`, or a password
field. The `identifier-login-name` feature alone is not enough. A
box word (newsletter, subscribe, search, coupon, promo, contact or comment) in
any supported language turns auto-fill off. A submit control named subscribe,
sign up or register also turns it off. When exactly one saved login matches the
frame URL and it has a username, the worker fills the empty identifier field
once for each document, with no click. It waits for the detector to settle (a
600 ms debounce). It never runs in a private window. It never runs in a
cross-origin embedded frame; only the top frame or a same-origin frame. It never
writes a non-empty field. It never fills a password. A host refusal or a non-empty field
ends the attempt for that document.

## Site rules and mappings

The [rules module](../extension/src/rules/index.ts) uses reviewed local data. Bind exact
top/frame origins, optional path, shadow-host chain, native owner, flow, role,
fingerprint, review expiry, and one live match. Require positive and negative
fixtures. Invalid, expired, disabled, or ambiguous rules block the operation.
Out-of-scope rules leave ordinary detection available.

Ask Jev builds these reviewed rules for a frame that the detector cannot read
(see [Ask Jev](#ask-jev)). A rule cannot override contradictory roles, blocked
rules, unsupported controls, or invalid origins. Only username and
saved-password sources are enabled in version 1.

Persist only selector, scope, fingerprint, and review metadata. The broker
keeps the mappings of the normal profile in one JSON file in its state directory
(see the [native README](../broker/README.md#field-mappings)). The file stays when the
extension is removed or loaded again. A private context keeps its mappings in
session storage and never persists them. On the first connect, the extension moves
old mappings from Chrome storage to the broker, then clears them from Chrome.
Support inspect, delete, and disable. Resolve again
after revisions. Selectors find candidates. Live handles bind approved targets.
Mappings grant no authority. Package rules and localized data locally.
Remote executable rules and DOM inference are excluded.

## Native protocol shape

Native messaging uses UTF-8 JSON with a four-byte little-endian length prefix
on Linux. The [TypeScript contract](../extension/src/contracts/broker.ts) and
[Go protocol](../broker/protocol.go) use literal version `passsman/9` and a
64,000-byte limit. Validate fields, types, enums, origins, duplicate keys, and
unknown keys before host operations. Malformed transport ends the connection.
Reserve stdout for frames.

The exchanges follow. The [native README](../broker/README.md#native-protocol)
lists the message types and error codes.

| Exchange | Request content | Response content |
| --- | --- | --- |
| Associate (`native-associate`) | Version and request ID. | `native-status` with `rbw` lock state. |
| Status (`native-status`) | Version and request ID. | `locked` and `pin` (`needed` or `given`). |
| Count (`native-count`) | Validated current browser context and the frame URL without fragment. | `native-count`: the number of items that match the frame URL, or an error such as `vault-locked`. |
| Match (`native-match`) | Validated current browser context and the frame URL without fragment. | `native-matches`: a list of `{id, name, hasTotp}` for items that match the frame URL, or an error such as `vault-locked`. |
| Approve (`native-approve`) | Context, frame URL without fragment, selected `itemId`, operation, and plan without values. The broker approves only an ID that matches the URL. | `native-approved` with an origin-bound one-use grant, or an error such as `item-not-found`, `reprompt-required`, `dux-unavailable`, or `denied`. |
| Release (`native-release`) | Exact context, frame URL without fragment, operation ID, plan digest, and grant ID. | Approved handle/value pairs once, or a fixed error code. |
| Release identifier (`native-release-identifier`) | Context, frame URL without fragment, and `itemId`. The broker checks the session, the match rule, and that the item has a username. | `native-identifier` with `value` (the username only), or `item-not-found`, `no-username`, `vault-locked`, `index-building` or `rate-limited`. No grant, no Dux prompt, no PIN, never a password or a code. |
| Filled (`native-filled`) | Grant ID, the fill status (`filled`, `partial`, `cancelled`, `abstained`), and the handles that were written. No value. Sent after the page reports the result. | An empty acknowledgement, or a fixed error code. The broker copies the code only when the item has TOTP and the password handle was written. The reply never holds the code. |
| Ask Jev (`native-ask-jev`) | Context and the payload of one frame: labels, names, types, flags. No value, URL or site name. | `native-jev`: input numbers for username and password (or `null`) and the sign-in probability, or `jev-unavailable` or `jev-no-fields`. |
| Mappings (`native-mappings-list`, `native-mapping-put`, `native-mapping-delete`) | An optional origin and cursor; one mapping definition; or a mapping ID. | `native-mappings` (a page of definitions and `next`), `native-mapping-saved`, `native-mapping-deleted`, or `mappings-unavailable`, `mappings-full`. |
| Cancel (`native-cancel`) | Grant identity. | Cancellation result. |
| Active tab URL | Broker to extension: `native-active-origin-query`. | Extension to broker: `native-active-origin` with the fragment-free URL and focus time, or `null`. The broker uses it once for the explorer filter and returns its origin as the Dux label. |
| Native state | Broker to extension, no reply: `native-state`. | `{"lock":{"locked":…},"pin":…}`. Sent to every associated session when the lock or PIN state changes. |

`native-lock` returns a status and changes nothing. `native-unlock` is
rejected with `unsupported-operation`. Both exist for old extensions only.

Bind each operation to session, profile/private context, tab/frame, document,
origins, group revision, item/revision, digest, nonce, and expiry. The broker
owns release. The worker checks the direct recipient. Retries cannot replay
release or revive grants.

Browser requests carry no PIN, approval boolean, executable/command, socket,
or caller-selected principal. The Dux socket carries correlated popup requests,
answers, and any PIN. Return fixed error codes and local UI copy. Never log raw
input, subprocess stderr, values, or PIN details.

## Broker services

Separate transport, policy, backend, approval UI, and attempt storage with Go
interfaces. One broker owns PIN state, attempts, request correlation, concurrency,
and grants. Serialize verification and bound pending work. Denial or disconnect
cancels without extraction.

Use `rbw unlocked`, metadata lookup, and exact item IDs. Recheck metadata and
item revision before extraction. Run `rbw get` after approval with fixed field
arguments. Values enter no command arguments or shell. Cancel subprocesses and
suppress late results. Preserve whitespace. Metadata lookup fetches no password.
Run every `rbw` command with `RBW_NONINTERACTIVE=1` and `RBW_ERROR_FORMAT=json`
so it fails at once instead of opening pinentry and prints a stable error code.
Map `reprompt_required` to `reprompt-required`, `not_found` to
`item-not-found`, and `locked` to the locked handling; keep the stderr text out
of logs and replies.

The Dux connector sends the item name and canonical origins, then accepts one
correlated answer. A lost connection grants nothing. Verifier and attempt-store
errors prevent release. Logs contain only bounded outcome codes and timings.

## Test corpus and acceptance

Use the [synthetic corpus](../extension/tests/corpus.ts) with production modules. Preserve
the 88 research scenarios and variants as traceable inputs. Mark deferred
operations outside version 1. Separate planned, executable, observed, and
infrastructure results. Page loading is not feature acceptance.

Cases define DOM/styles, roles, groups, flow, allowed/forbidden writes, frame
context, and ordered mutations. Cover external controls, multiple/modal forms,
identifier-first login, localization, reactive frameworks, shadow roots, slots,
hydration, and approved frames.

Cover wrong origins/ports, unapproved frames, navigation during approval,
replacement, reentrant events, edits, restart, disconnect, replay, stale items,
and permission loss. Denial and absent Dux must produce zero extraction calls.
Require zero unauthorized-origin releases and forbidden-role writes.

Host tests cover all icon states, unlock failure, wrong PIN, concurrent attempts,
persistent limits, green-state approval, sleep expiry, and retained authorization
after screen lock or idle time. Synthetic tests need separate live evidence.

Test the packaged extension in desktop Google Chrome with synthetic credentials
first. Exercise the toolbar button, item names, live Dux UI, and direct delivery.
Record versions, permissions, source/build identity, results, limits, and rollback.
Measure recognition, abstention, fill, mutation latency, work slices, and memory.
DOM-only tests do not prove the packaged UI or `logind` handling.

Record imported code/data revisions, files, licenses, and notices in the
[source ledger](../SOURCES.md). The [threat model](threat-model.md) records trust
limits. Research and fixtures alone do not prove release readiness.
