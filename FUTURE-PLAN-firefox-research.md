# FUTURE PLAN: the Research workspace variant on Firefox

Status: plan only. Not implemented. Ruled 2026-09-03.

## The ruling

Operator, 2026-09-03: "the passman will live in the following workspaces:
internet, research, dev. never in corp. however, research-wks is firefox. if
is different, so we need to add FUTURE-PLAN for it, do not implement
ff-extension yet."

So: Internet and Developer get the Chrome and Chromium extension first.
Research gets the same design later, on Firefox. Corporate never gets any of
it.

## What is the same

- The host side does not change. `paranoid-credential-agent`, the approval
  dialog, the lock state machine, the PIN verification, the attempt limiter,
  and the top-bar indicator are one implementation for every room that has the
  extension.
- That shared host follows the September 5
  [vault-PIN ruling](open-decisions.md#2-separate-vault-pin-and-request-approval--selected):
  separate six-digit vault PIN in the first request's ALLOW/DENY popup after
  desktop unlock, then approval without PIN until desktop lock. No separate
  Unlock action or routine five-minute PIN expiry. This adds no Firefox work now.
- The boundary rule does not change. The native-messaging manifest and the
  agent socket exist only inside the containers that are allowed the
  extension. The Research container joins that set when this plan is built,
  and not before.
- The request protocol, the origin binding, and the fill plan do not change.

## What is different on Firefox

- Firefox loads a WebExtension. Most of the code is shared with the Chrome
  build, but the manifest, the packaging, and the signing differ. A
  self-hosted extension needs Mozilla signing, or a Firefox build and policy
  that allow unsigned extensions. This is to be verified against the Firefox
  version the room runs.
- The native-messaging host manifest lives in a different place and uses an
  `allowed_extensions` key, keyed by the extension ID Mozilla assigns.
- Installation policy is `policies.json` with `ExtensionSettings`, not Chrome
  policy.
- KeePassXC-Browser already ships for Firefox, so the section 16 prototype and
  the Phase 2 fork both cover Firefox in principle.

## Open points before this plan can be built

1. Which vault the Research variant serves. PROVISIONER-006 gives researchers a
   second isolated `for-kasm` vault beside `for-public`. The 2026-08-26 note
   asks whether that second vault stays. Decision 4 in `open-decisions.md`.
2. Where the fill happens. Research Firefox on the laptop is the client for
   server-hosted KASM at `kasm.kx-71.com`. Pages inside the remote KASM desktop
   are pixels to the local extension and cannot be filled by it. The variant
   fills only pages that Firefox itself renders. Whether a fill inside the KASM
   desktop is wanted, and where such a client would run, is not decided.

## Not in this plan

- No Firefox extension is built, packaged, signed, or installed now.
- No Research container change now: no manifest, no socket, no policy.
- No indicator on the Research room until the variant exists, because the
  extension exists only where the indicator does.
