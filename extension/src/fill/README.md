# Guarded filling

`createFiller(adapter)` separates value-free `prepare(plan)` from one
`commit(prepared, grant, handleValues)`. The content adapter keeps the
opaque token locally. A serialized plan cannot recreate it. The current
prepared state expires after two minutes. Commit, cancellation, destruction,
or expiry retires it. It holds selected target identity and the overwrite
baseline. Keep credential values out of observations, DOM attributes, event
payloads, and diagnostics.

After approval and before release, call `revalidate(prepared)` without values.
It checks the retained targets, original baseline, current document, and
expiry. It retires invalid state. It keeps the original plan and deadline.
Commit repeats the checks after delivery.

`resolve(handle)` must drain lifecycle mutations and return the exact element,
current `FieldObservation`, and current `GroupAssessment`. Recompute the
group. For example, a change to a submitter's `.value` can change the flow
without an attribute mutation. Re-resolve mappings in their original scope.
Manual filling also needs a group with no blocking condition.

The host owns matching, approval, and release. The content adapter checks
that `isGrantActive` applies to the direct delivery being processed.
The host consumes the release grant. The local filler reserves the operation
before focus, setters, or events. Replay fails. Document registration and
host policy invalidate state after a restart.

Values are keyed by approved handles. The set of handles must match the plan.
A value source must match the field role, including in manual mode. The
current library also validates generated-password confirmation and
one-time-code payloads, in one field or in segmented slots. The one-time code
fill (operation `otp`) is in version 1. Generation is outside version 1.

The filler uses the value setter from the element's own DOM realm. It then
dispatches `input` and `change`. It checks all targets before and after focus,
the setter, and each event. It stops on changed document, group, flow, owner,
submitter, role, eligibility, grant, or value. If any write took place, it
reports `partial` and leaves that write in place. A completed fill proves the
DOM retained the values through these checks. Submit the form manually.

Exposure checks include geometry, composed ancestors, opacity, clipping,
viewport intersection, and label-aware hit tests. CSS filters, masks, and
complex clip paths cause abstention. The adapter also checks same-origin
frame ancestors. A distinct origin requires explicit host approval of both
origins and `isFrameExposed` proof. Missing proof yields
`unverified-frame-exposure`.

[Unit tests](fill.test.ts) cover roles, operations, identity, and payload
guards. The browser suite in `tests/` exercises setters, events,
frames, and layout.
