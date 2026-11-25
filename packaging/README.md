# Chrome and Chromium prototype

This directory packages the local implementation. It is a development
prototype. Building it does not install a host service or change a running browser.
Use synthetic accounts until the browser and host authorization tests pass.

Build on HPE with the module's `npm run build:extension` target. The output is
`build/extension/`: bundled `background.js`, `content.js`, and `popup.js`, plus
this manifest, popup HTML, and CSS. Load that directory as an unpacked extension
in a disposable Chrome or Chromium profile. No Firefox package is produced.

The host is intentionally absent from an ordinary unpacked install. Detection
then shows exactly **Form detected, but vault locked**. The toolbar reports the
missing host. It has no JavaScript approval shortcut, page message bridge,
localhost fallback, clipboard path, or credential storage.

## Native installation contract

The fixed native host name is `com.kx71.passsman`. Replace both placeholders in
`native-host-manifest.template.json` with the exact extension ID and absolute
native executable path for the selected installation. A placeholder manifest
is a review template, not an installable native configuration. Native host
manifests allow exactly one explicit extension origin; no wildcard or alternate
ID is permitted. The extension ID from a disposable unpacked test profile is
not a production ID or a release signing key.

| Room | Browser | Native manifest location inside that room |
| --- | --- | --- |
| Internet | Google Chrome | `/etc/opt/chrome/native-messaging-hosts/com.kx71.passsman.json` |
| Developer | Chromium | `/etc/chromium/native-messaging-hosts/com.kx71.passsman.json` |
| Corporate | Any browser, including Chromium | Absent |
| Research | Firefox | Absent |

The native executable must reach only its room-specific endpoint. The host
must authenticate that endpoint's room and user. A browser-supplied room name,
the executable name, or a shared container UID cannot establish that identity.
Do not mount the general rbw-agent socket, its SSH-agent socket, vault files,
or master credentials into a room. Room policy and endpoint deployment are
still integration work; this template does not prove isolation.

For the temporary interactive prototype, the room-side `passsman-bridge`
connects to `passsman-interactive-host --listen` on the outer host. That
listener authenticates the configured peer UID, bridge executable and room
cgroup. It uses real `HostUI` dialogs and synthetic credentials, with host
lock-record observation. The exact launcher settings and proof boundaries
are in the [native README](../native/README.md#interactive-host-and-authenticated-room-socket).
The configurable fixture and separate always-YES E2E shim remain available
for unattended tests; neither supplies evidence of a person's host decision.

Automatic fixture approval is for disposable tests only and must never appear
in a production launcher. The interactive test host requires a real decision,
but still cannot read a real vault. The production
host shows the origin and account choice and offers **ALLOW** or **DENY**
before extracting values. The first credential request while the vault is
locked opens that host prompt with a six-digit vault PIN entry. This vault PIN
is separate from the desktop screen-unlock PIN. Subsequent requests still need
host approval, but do not ask for the PIN again until the desktop locks or the
user explicitly locks the vault. There is no timer-based PIN prompt.

The toolbar can request filling, generation, or capture while the vault is
locked. Its **Lock vault** button only locks an unlocked vault; there is no
separate unlock prerequisite. The host prompt opens directly and does not
depend on notifications. The popup never collects a PIN. This is the current
prototype contract, not installed-room or desktop-lock acceptance.

## Permissions

- HTTP and HTTPS host access supports detection while locked in each permitted
  frame. `activeTab` alone cannot meet always-on detection. Opaque, related,
  browser-internal and restricted pages remain unavailable.
- `nativeMessaging` reaches only the fixed native host.
- `webNavigation` supplies current frame and document identity and cancels
  stale operations after navigation or route changes.
- `activeTab` identifies the toolbar's active tab.
- `storage` holds local, non-secret confirmed mapping metadata. Private-window
  mappings use session storage. No
  vault values, grants, PINs, page HTML, or cookies may be stored.

The package has no web-accessible resources, remote script, remote rule loader,
or telemetry endpoint. Incognito uses a separate worker context. That setting
still requires real normal/private-profile acceptance tests.

## Current behavior and limits

The toolbar and field button share prepare, host approval, a fresh
value-free ready check, release,
exact document delivery, and shared fill validation. Detection itself makes
only state queries. One approved operation returns explicit filled, partial,
cancelled, or abstained results. No form is submitted. Worker/native restart
requires fresh document registration and approval.

Native state polling updates visible pages every five seconds. The host
rechecks lock before extraction; a locked host does not rely on this display
interval. A lock cannot retract a value already delivered to a site.

Registration, password-change, and password-reset actions use the selected
flow to request host generation. The host must store an encrypted pending
record before releasing a generated password to the exact prepared document.
The popup never displays the password. A host without that adapter refuses the
operation.

For a supported account form, **Capture entered credentials** asks the host
for approval before reading its current field values. Capture is an explicit
action; there are no general input or submit listeners. The pending section
offers capture of generated fields, then **Save new account**, **Update
selected account**, or **Discard**. The host owns account selection and the
final save/update confirmation. The extension reports an unknown website
outcome and does not infer success from submission, navigation, or disappearing
fields. It never submits the form. Discard does not erase values already sent
to a page.

These controls are source integration for the prototype, not installed-room
acceptance. The popup shows only active, document-bound pending metadata.
Host recovery of encrypted pending records after a worker, browser, or host
restart needs a separate recovery surface and fresh authorization; the popup
does not recover or replay credentials itself.

Manual field preview and confirmation plus reviewed mapping import, inspection, disable, and delete are
connected to the toolbar. Mapping data changes field interpretation only; the
host still approves each fill. Automatic selector learning from a clicked field
is not implemented. The manual path does not override contradictory role/flow
evidence or hidden/ineligible controls.
Cross-origin frame identity and host approval are represented, but the current
content adapter has no trusted parent-frame exposure verifier. It refuses
secret filling when it cannot verify that the containing frame is exposed.
The existing host bar remains unchanged. This package does not prove Internet
Chrome, Developer Chromium, Corporate denial, or Research denial on installed
rooms. Keep the implementation issue open until those surfaces pass.

The coordinator's temporary HPE Internet setup has loaded the unpacked
extension in Google Chrome. Loading the extension and starting the native
bridge/listener are setup observations; the synthetic host approval/fill and
multiple-match chooser are now proven. [Implementation status](../IMPLEMENTATION-STATUS.md)
and the activity record own the current evidence and exact temporary
installation identity.

For disposable-profile rollback, close the test browser and delete only its
test profile and explicitly installed fixture manifest. For the temporary
prototype loaded in a person's existing Internet profile, keep that profile.
Remove only
the exact prototype extension, launcher, manifest and mounts recorded by its
installation owner. The live prototype cleanup remains coordinator-owned.
For a future deployed rollback, use the normal committed closure/session path in
[`DEPLOY.md`](../../../DEPLOY.md). Never restart Waybar by hand.
