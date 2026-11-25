# Guarded filling

`createFiller(adapter)` separates a value-free `prepare(plan)` from one
`commit(prepared, grant, handleValues)`. The content adapter must retain the
returned opaque token locally. A serialized plan cannot recreate it. The
prepared state expires after 30 seconds and is cleared on commit, cancel,
destruction, or expiry. It contains only selected target identity and the
baseline needed to preserve an existing edit. No value enters an observation,
DOM attribute, event payload, or diagnostic result.

After host approval and before native release, call the value-free
`revalidate(prepared)`. It checks the retained targets, original overwrite
baseline, current document and expiry. It returns only `prepared` or an
`abstained` reason, and retires invalid state. It never creates a new plan or
extends the approval window. Commit still repeats all checks after delivery.

`resolve(handle)` must drain current lifecycle mutations and return the exact
element, its current `FieldObservation`, and its current `GroupAssessment`.
Recomputing the group matters: changing an input submitter's `.value` can change
the flow without an attribute mutation. A stale cached group does not satisfy
this interface. Mappings must be re-resolved in their exact scope on each call;
manual filling requires a targeted group with no unresolved blockers.

The host owns grant authority, item matching, approval and release. The content
adapter's `isGrantActive` accepts only the particular direct delivery currently
being processed. A grant's shape alone grants nothing. The host consumes its
release authority and sends a reserved delivery projection; the local filler
reserves the operation before focus, setters or events. Delivery cannot be
replayed in the same filler. Document re-registration and host policy own
restart invalidation.

Values are keyed by the approved handles. Every handle must be present, and
extra handles are refused. Two new/confirmation targets must receive the same
generated value. Segmented OTP uses one digit per handle in approved slot order;
the slot count must exactly represent the code. Sources cannot cross semantic
roles, and manual mode cannot override these restrictions.

The current event sequence is native owner-realm value setter, `input`, then
`change`. The filler verifies all selected targets before and after focus,
setting, and each event. It stops on changed document, group, flow, owner,
submitter, role, eligibility, grant, or value. It reports `partial` after any
write rather than claiming rollback. A complete result proves the DOM retained
the values through these events. It does not prove framework acceptance or
successful authentication. Submission is never attempted.

Visibility checks include current geometry, composed ancestors, effective
opacity, clipping, viewport intersection, and label-aware hit tests. CSS filters,
masks and nontrivial clip paths currently abstain. Same-origin frame ancestors
are checked too. A cross-origin embedding requires `isFrameExposed` proof from
the browser adapter in addition to explicit host approval of both origins.
Without that proof, filling abstains with `unverified-frame-exposure`.

`fill.test.ts` covers pure role, operation, identity and payload guards. Browser
tests must exercise actual setters, event reentrancy, frames and layout. All
project builds and tests run on HPE, not on the control workstation.
