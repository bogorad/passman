# Passsman browser implementation

Continued the authorized swarm implementation on `passsman` after the operator
asked for all feasible progress. Pre-generated per-user credentials remain the
temporary backend assumption. The completed external research remains unchanged
input; its full combined scope remains the target.

Added the detector, Chrome document lifecycle, guarded filler, localized rules,
manual selection, mapping controls, packaged popup, and native broker. The host
owns account selection, PIN verification, approval, extraction, generated
passwords, encrypted pending records, and confirmed writes. The browser keeps
no vault or credential cache and never submits a form.

Real packaged-browser checks found a popup script-loading defect that library
tests missed. Loading the module as a module restores its status display.
Independent native review also found pending-snapshot overflow and disconnected
operation cancellation; both received focused corrections and regressions.

All builds and tests use the isolated HPE workbench. The work does not install
services, change the active session, restart Waybar, or access real vault values.
Internet and Developer are the intended rooms; Corporate remains excluded and
Firefox remains deferred. Installed-room acceptance and the remaining full
corpus work stay open in `dpl-8gdn`.

The operator supplied Naturgy's login as a compatibility target. The test host
received HTML for the site's JavaScript assets, so its login application could
not render. This does not explain the reported Bitwarden failure or prove
Passsman compatibility. No credentials were entered or submitted there.

The operator then requested an always-approve host shim for end-to-end tests.
It is a separate synthetic native executable. It cannot access a real vault.
The configurable fixture remains available for rejection tests.

The operator then changed the vault-unlock policy: a separate six-digit vault
PIN belongs in the first password request's ALLOW/DENY host popup after desktop
unlock. Successful verification lasts until the desktop locks; later requests
still require ALLOW/DENY without another PIN prompt. This replaces the shared
desktop-PIN and idle-timeout design for Passsman. Use the direct host popup now;
notification integration is only a possible later step. Existing generated
credentials and the deployed PIN provisioning schema remain unchanged.

The first-request review found that DENY incorrectly consumed a PIN attempt,
and form preparation expired before the host dialog's allowed interaction
window. The corrections preserve per-request approval and short credential
grants while removing those extra sources of PIN friction. Registration at a
new site without an existing host item remains an explicit implementation gap.

Current component and verification boundaries are recorded in
[the local implementation status](../hp-elite/chrome-ext/passsman/IMPLEMENTATION-STATUS.md).
