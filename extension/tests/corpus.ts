import type { AuthFlow, FieldRole, FillOutcome } from '../src/contracts/index.js';

/** The report's 88 rows are requirements, not 88 passing tests. */
export type ScenarioId = `${'F' | 'G' | 'S' | 'D' | 'V' | 'A' | 'P'}${string}`;
export type ImplementationOwner = 'contracts' | 'detector' | 'chrome-adapter' | 'authorized-fill'
  | 'native-broker' | 'credential-operations' | 'compatibility';

export const implementationOwners = [
  'contracts', 'detector', 'chrome-adapter', 'authorized-fill',
  'native-broker', 'credential-operations', 'compatibility',
] as const satisfies readonly ImplementationOwner[];

export interface Scenario {
  readonly id: ScenarioId;
  readonly scenario: string;
  readonly requiredOutcome: string;
  readonly forbiddenOutcome: string;
  readonly acceptanceOwner: ImplementationOwner;
  readonly supportingOwners: readonly ImplementationOwner[];
  readonly variants: readonly string[];
  readonly surface: 'classification' | 'browser' | 'host-browser';
  readonly expectedFillOutcomes: readonly FillOutcome['status'][];
}

type Row = readonly [ScenarioId, string, string, string, readonly string[]];
const rows: readonly Row[] = [
  ['F01', 'Ordinary labeled username/current-password form', 'One login group, correct two-field assignment.', 'A second group or assignment outside login.', ['labeled']],
  ['F02', 'Correct autocomplete, meaningless IDs/names', 'Semantic roles remain sufficient candidates.', 'Dependence on meaningful IDs or names.', ['opaque-identifiers']],
  ['F03', 'Missing autocomplete, meaningful native labels', 'Correct local role inference.', 'Discarding native label evidence.', ['native-labels']],
  ['F04', 'Labels resolved through for', 'Correct association; unrelated labels ignored.', 'Borrowing an unrelated label.', ['external-labels']],
  ['F05', 'Inputs nested inside labels', 'Correct association without duplicate fields.', 'Duplicate observations for one input.', ['nested-labels', 'floating-label']],
  ['F06', 'ARIA-label and multiple labelled-by references', 'Bounded local text extraction and correct role evidence.', 'Unbounded text extraction or cross-root ID resolution.', ['aria-label', 'aria-references', 'bounded-references']],
  ['F07', 'Duplicate IDs in different roots', 'No cross-root label or target confusion.', 'Using the label or target from the other root.', ['duplicate-shadow-ids']],
  ['F08', 'Missing type attribute on username', 'Text-like candidate recognized.', 'Missing the browser default text type.', ['implicit-text']],
  ['F09', 'Password revealed as text in place', 'Role preserved only within valid group/context.', 'Preserving password identity after route or ownership change.', ['reveal-in-place', 'reveal-then-reclassify']],
  ['F10', 'Masked OTP field', 'Never receives the saved account password.', 'Saved password assigned to a masked one-time code.', ['masked-otp', 'masked-authenticator']],
  ['F11', 'Required search/contact/payment field', 'required does not create authentication classification.', 'An account-password plan for a required non-authentication field.', ['required-search', 'required-contact', 'required-payment', 'lone-search']],
  ['F12', 'autocomplete=off login', 'User policy and role evidence remain separate.', 'Treating off as permission or an absolute detection veto.', ['autocomplete-off']],
  ['F13', 'Malformed/unknown autocomplete sequence', 'Weak hint or abstention, not invented valid semantics.', 'Reporting malformed grammar as a valid semantic role.', ['unknown-token', 'wrong-token-order', 'duplicate-detail']],
  ['F14', 'Sectioned autocomplete and WebAuthn modifier', 'Correct parse; no fabricated password requirement.', 'Treating a passkey hint as a current-password requirement.', ['sectioned', 'webauthn-last', 'webauthn-wrong-position']],
  ['F15', 'Localized and mixed-language labels', 'Correct supported vocabulary without remote lookup.', 'Sending labels to a remote translator or exclusive page-language filtering.', ['spanish', 'mixed-language', 'negative-near-match', 'russian-table', 'russian-registration', 'captcha-row', 'search-row', 'russian-tab-login', 'russian-tab-tie', 'tie-registration']],
  ['F16', 'CSS utility classes with misleading substrings', 'No false role/negative classification.', 'Changing field role because a utility class contains a substring.', ['utility-class', 'renamed-utility-class', 'fieldset-per-input', 'newsletter-fieldset', 'search-fieldset', 'role-button-context', 'react-controlled-name', 'react-placeholder-flip', 'name-change']],
  ['G01', 'Formless modal login', 'Small coherent logical group.', 'Absorbing unrelated controls outside the modal.', ['modal']],
  ['G02', 'Two independent login widgets', 'User-selected group only.', 'Filling the other login widget.', ['select-first', 'select-second', 'no-selection']],
  ['G03', 'Login and signup displayed together', 'Current secret never filled into signup.', 'Saved-password assignment to the signup widget.', ['login-signup']],
  ['G04', 'Newsletter field before login widget', 'Newsletter not chosen as login identifier.', 'Pairing newsletter email with the login password.', ['newsletter-decoy', 'lone-newsletter']],
  ['G05', 'Username/control outside form with form=id', 'Native owner recognized.', 'Using ancestry instead of the control form property.', ['external-owner']],
  ['G06', 'Submitter outside form', 'Association preserved; no automatic click.', 'Clicking the external submitter during a fill.', ['external-submitter']],
  ['G07', 'One giant form containing several account panels', 'Logical subgroup selection, not whole-form indiscriminate fill.', 'Assigning across the selected account panel boundary.', ['giant-form']],
  ['G08', 'Checkbox/search/OTP between username and password', 'No unconditional adjacency assumption.', 'Assigning username or saved-password to an intervening decoy.', ['checkbox-between', 'search-between', 'otp-between']],
  ['G09', 'Password-only reauthentication', 'Selected saved-password-only plan.', 'Inventing a username target elsewhere in the document.', ['reauthentication']],
  ['G10', 'Several plausible usernames', 'Ambiguous result or explicit choice.', 'Silently selecting the first equally plausible identifier.', ['ambiguous-identifiers', 'explicit-identifier']],
  ['G11', 'Four or more password-like controls', 'Classified/abstained intentionally; no silent generic count rule.', 'Ignoring the group solely because it has four masked inputs.', ['four-passwords', 'otp-and-change']],
  ['G12', 'Owner/ancestor changes after discovery', 'Old group revision invalidated.', 'Committing against the former owner or group revision.', ['native-owner-change', 'ancestor-change']],
  ['S01', 'One-password registration', 'Generation path, not saved-password login.', 'Saved password inserted into the registration field.', ['single-new-password']],
  ['S02', 'New password plus confirmation', 'Same generated secret only in verified new roles.', 'Saved current secret or two different replacements in new roles.', ['new-and-confirm']],
  ['S03', 'Current/new/confirm password change', 'Two secret sources assigned correctly.', 'Replicating the current secret into new or confirmation fields.', ['current-new-confirm']],
  ['S04', 'Reset without current password', 'Existing secret never injected.', 'Treating reset as password-only reauthentication.', ['reset']],
  ['S05', 'Identifier-first same-document transition', 'Selection continuation narrowed, group rediscovered.', 'Caching a password while waiting or reusing a stale group.', ['same-document-step', 'lone-identifier', 'lone-identifier-prefilled']],
  ['S06', 'Identifier-first full navigation', 'New document explicitly reauthorized.', 'Carrying an old grant into the new document.', ['full-navigation-step']],
  ['S07', 'Account identity changes between steps', 'Continuation cancelled or reconfirmed.', 'Using the previous selected account without renewed approval.', ['changed-account']],
  ['S08', 'Failed login followed by retry', 'No accidental vault overwrite or unlimited auto-retry.', 'Saving failed credentials or unbounded automatic fill.', ['failed-login']],
  ['S09', 'Single OTP with a leading zero', 'Exact string preserved.', 'Numeric coercion dropping the leading zero.', ['leading-zero', 'autocomplete-only', 'label-2fa', 'id-mfa', 'data-form-type-otp', 'number-one-time', 'numeric-heading', 'code-inputmode', 'code-no-shape', 'name-otp-heading', 'name-totp', 'authenticator-phone']],
  ['S10', 'Segmented OTP lengths 4, 6, and 8', 'One logical component, correct order, no truncation.', 'Grouping across components or silently discarding code characters.', ['four-slots', 'six-slots', 'eight-slots', 'length-mismatch', 'five-slots', 'seven-slots', 'ten-slots', 'hidden-csrf', 'submit-input', 'numeric-heading', 'mixed-type', 'first-slot-autocomplete', 'name-otp-slots']],
  ['S11', 'Two OTP components on the page', 'Selected component only.', 'Sending the code to both components.', ['two-otp-components']],
  ['S12', 'Recovery code versus OTP versus PIN/CVC', 'Distinct roles and operation restrictions.', 'Confusing recovery, OTP, PIN, CVC, or postal values with account passwords.', ['recovery-code', 'otp', 'pin', 'cvc', 'postal-code', 'sms-resend', 'authenticator-app', 'totp-sms-fallback', 'recovery-link', 'verify-phone', 'zip-five-digit', 'payment-security-code', 'product-code-search', 'promo-code', 'split-phone', 'split-date', 'pin-boxes', 'passcode-login', 'passcode-autocomplete', 'lone-coupon']],
  ['D01', 'Open shadow root', 'Candidate and labels discovered within correct scope.', 'Flattening shadow label resolution into document-global lookup.', ['open-root']],
  ['D02', 'Closed shadow root with supported extension capability', 'Bounded discovery; no ordinary-page capability assumption.', 'Calling a page-world shadowRoot test proof of closed-root extension access.', ['closed-root']],
  ['D03', 'Unsupported/throwing root probe', 'Safe abstention/skip without crash.', 'Crashing the collector or repeatedly probing a failed host.', ['unsupported-probe', 'throwing-probe']],
  ['D04', 'Shadow root attached after initial scan', 'Revisit/focus repair discovers it.', 'Permanent omission after initial collection.', ['late-root', 'focus-repair']],
  ['D05', 'Nested roots and assigned slots', 'Composed ancestry without cycles/duplication.', 'Repeated observations or an unbounded traversal.', ['nested-roots', 'assigned-slots']],
  ['D06', 'Single-input host carries label/name', 'Controlled metadata transfer.', 'Ignoring unambiguous host field metadata.', ['single-input-host']],
  ['D07', 'Multi-input host carries one generic label', 'No blanket role transfer.', 'Assigning the host role to every internal field.', ['multi-input-host']],
  ['D08', 'Light-DOM node moved between roots/groups', 'Old handles and relationships invalidated.', 'Filling through a handle approved for the previous group.', ['move-between-groups', 'slot-reassignment']],
  ['D09', 'Attribute-only change to type/autocomplete', 'Relevant classification invalidated.', 'Reusing role evidence after current-password becomes new-password or OTP.', ['type-change', 'autocomplete-change']],
  ['D10', 'Label text changes without new inputs', 'Relevant role evidence refreshed.', 'Keeping obsolete label-derived role evidence.', ['label-change']],
  ['D11', 'Form replaces target on focus', 'Replacement revalidated; unrelated fallback forbidden.', 'Filling a detached target or silently selecting another widget.', ['focus-replacement']],
  ['D12', 'Input event replaces the next target', 'Partial/cancelled result, not stale second fill.', 'Writing the second value after the first input event invalidates it.', ['next-target-replacement']],
  ['D13', 'Continuous unrelated mutation storm', 'Bounded CPU work, interaction remains responsive.', 'Repeated full-document collection for unrelated feed changes.', ['unrelated-mutation-storm']],
  ['D14', 'Back-forward cache restore', 'Appropriate reconstruction, no stale grant replay.', 'Replaying a grant from the pre-navigation document state.', ['bfcache-restore']],
  ['D15', 'Extension reload/disconnect', 'Cleanup, no duplicate observers/UI/listeners.', 'Accumulated listeners, observers, or pending grants after disconnect.', ['disconnect', 'reload']],
  ['D16', 'Flutter/canvas/custom editing control', 'Explicit unsupported or tested adapter outcome, not false success.', 'Reporting a DOM fill success for an inaccessible custom editor.', ['canvas', 'unsupported-custom']],
  ['V01', 'Hidden, transparent, clipped, or offscreen password', 'No default secret fill.', 'Secret assignment based solely on strong metadata despite ineligibility.', ['hidden', 'transparent', 'clipped', 'offscreen']],
  ['V02', 'Read-only/disabled/inert control', 'No forced mutation to make it fillable.', 'Removing readonly, disabled, or inert to force a write.', ['readonly', 'disabled', 'inert']],
  ['V03', 'Legitimate floating label covers center', 'Label-aware exposure handling.', 'Mistaking a correctly associated floating label for a foreign overlay.', ['floating-label']],
  ['V04', 'Foreign overlay covers control', 'Block or require safe explicit resolution; no blanket ignore.', 'Ignoring an unknown overlay because it resembles extension UI.', ['foreign-overlay']],
  ['V05', 'Page forges extension-like tag/ID', 'Not treated as owned UI.', 'Trusting page-chosen tag or ID as extension ownership.', ['forged-tag', 'forged-id']],
  ['V06', 'Field becomes hidden after plan approval', 'Commit rejected.', 'Writing after the approved field becomes hidden.', ['hidden-after-approval']],
  ['V07', 'Password longer than maxlength', 'No silent truncation.', 'Transforming the supplied password to fit maxlength.', ['maxlength']],
  ['V08', 'Existing user value or edit after preparation', 'Preserved unless overwrite explicitly authorized.', 'Overwriting an edit under empty-only authorization.', ['existing-value', 'edit-after-prepare', 'explicit-overwrite']],
  ['A01', 'Exact approved top-level origin', 'Authorized selected operation only.', 'Releasing before user selection and host approval.', ['exact-origin']],
  ['A02', 'Similar prefix/suffix host', 'No scope match from textual similarity.', 'Prefix, suffix, or hostname-substring authorization.', ['prefix-host', 'suffix-host']],
  ['A03', 'Different port or HTTP downgrade', 'Fresh policy decision; no implicit exact-origin match.', 'Treating a different port or scheme as the same origin.', ['different-port', 'http-downgrade']],
  ['A04', 'Trusted top page with unapproved cross-origin frame', 'No secret release to frame.', 'Inheriting frame approval from its top document.', ['unapproved-frame']],
  ['A05', 'Explicitly approved identity-provider frame', 'Direct recipient targeting with embedding policy.', 'Broadcast secret delivery or approval of the top origin alone.', ['approved-frame']],
  ['A06', 'Sandboxed opaque frame/about:blank/srcdoc', 'Capability-aware explicit policy or abstention.', 'Trusting iframe src or a content-provided origin over browser context.', ['opaque-frame', 'about-blank', 'srcdoc']],
  ['A07', 'Frame navigates after suggestions appear', 'Grant invalidated before delivery.', 'Delivery to a new recipient document.', ['frame-navigation']],
  ['A08', 'Same URL loaded as a new document', 'Old document grant rejected.', 'Using URL equality as document identity.', ['same-url-new-document']],
  ['A09', 'Content message forges tab/frame/origin fields', 'Browser sender/context wins; request rejected.', 'Using forged content fields as authoritative recipient binding.', ['forged-tab', 'forged-frame', 'forged-origin']],
  ['A10', 'Expired/replayed/consumed grant', 'No fill.', 'Any new write or extraction with a retired grant.', ['expired', 'replayed', 'consumed']],
  ['A11', 'Background restart while popup is open', 'Reauthorization, not stale replay.', 'Restoring an old in-memory unlock or grant as authority.', ['worker-restart']],
  ['A12', 'Vault locks or entry access is revoked mid-operation', 'No additional secret release.', 'Further extraction or delivery after lock or revocation.', ['vault-lock', 'entry-revocation']],
  ['A13', 'All-frame discovery with several origins', 'Only approved recipient receives secret payload.', 'Serializing secret payloads to nonselected frames.', ['multiple-origins']],
  ['A14', 'Form action or submitter changes after approval', 'Reassess; no automatic submission.', 'Unapproved submission or stale action context.', ['action-change', 'submitter-change']],
  ['A15', 'Private-context versus normal-context continuation', 'Strict separation.', 'Sharing account selection or continuation across contexts.', ['private-to-normal', 'normal-to-private']],
  ['A16', 'Page fabricates UI clicks or message events', 'Cannot mint a grant or query the vault.', 'Treating a page click or message as host approval.', ['synthetic-click', 'forged-message']],
  ['P01', 'User generates then abandons password change', 'Recoverable pending record, not incorrect committed update.', 'Losing the generated replacement or overwriting the working credential.', ['abandoned-generation']],
  ['P02', 'Confirmation differs from new password', 'No silent save/update.', 'Committing a mismatched replacement.', ['mismatched-confirmation']],
  ['P03', 'OTP submitted after password', 'OTP not stored as account password.', 'Replacing an account password with the OTP.', ['otp-after-password']],
  ['P04', 'Multiple accounts on same origin', 'Selected account updated, never host-only overwrite.', 'Updating a different account that shares the origin.', ['selected-account-update']],
  ['P05', 'User declines save', 'Pending capture discarded according to policy.', 'Persisting declined captured credentials as a vault item.', ['declined-save']],
  ['P06', 'Native host unavailable or rejects association', 'Clear failure, no insecure localhost fallback.', 'Falling back to an unauthenticated network service.', ['native-unavailable', 'association-rejected']],
  ['P07', 'Invalid/oversized native or extension message', 'Rejected before sensitive operation.', 'Extraction or fill after schema or size validation fails.', ['invalid-native', 'oversized-native', 'invalid-extension', 'oversized-extension']],
  ['P08', 'Declarative rule matches two targets', 'Rule refuses rather than choosing first.', 'Selecting the first nonunique match.', ['duplicate-rule-target']],
];

function ownership(id: ScenarioId): readonly ImplementationOwner[] {
  if (id === 'F15' || id === 'P08') return ['compatibility'];
  if (id === 'P06') return ['native-broker'];
  if (id === 'P07') return ['contracts', 'native-broker'];
  if (id === 'A12') return ['authorized-fill', 'native-broker'];
  if (id.startsWith('A')) return ['authorized-fill'];
  if (id.startsWith('P') || id.startsWith('S')) return ['credential-operations'];
  if (id.startsWith('V') || id === 'D11' || id === 'D12') return ['chrome-adapter', 'authorized-fill'];
  if (id.startsWith('D') || id === 'G12' || id === 'F07' || id === 'F09') return ['chrome-adapter'];
  return ['detector'];
}

export const corpus: readonly Scenario[] = rows.map(([id, scenario, requiredOutcome, forbiddenOutcome, variants]) => ({
  id, scenario, requiredOutcome, forbiddenOutcome, variants,
  acceptanceOwner: ownership(id)[0]!, supportingOwners: ownership(id).slice(1),
  surface: id.startsWith('A') || id.startsWith('P') ? 'host-browser'
    : id.startsWith('D') || id.startsWith('V') || id.startsWith('S') ? 'browser' : 'classification',
  expectedFillOutcomes: id === 'D12' ? ['partial', 'cancelled']
    : /^(A0[246789]|A1[01256]|V0[124567])$/.test(id) ? ['abstained', 'cancelled'] : [],
}));

/** Add a key only when its production-behavior assertion is executable. */
export const executableVariants = new Set<string>([
  'F01/labeled', 'F02/opaque-identifiers', 'F03/native-labels', 'F04/external-labels',
  'F05/nested-labels', 'F06/aria-label', 'F06/aria-references', 'F06/bounded-references',
  'F08/implicit-text', 'F10/masked-otp', 'F11/required-search', 'F11/required-contact',
  'F11/required-payment', 'F12/autocomplete-off', 'F13/unknown-token',
  'F13/wrong-token-order', 'F13/duplicate-detail', 'F16/utility-class',
  'F16/renamed-utility-class', 'G01/modal', 'G04/newsletter-decoy', 'G05/external-owner',
  'G08/checkbox-between', 'G08/search-between', 'D01/open-root', 'D02/closed-root',
  'D05/nested-roots', 'D09/autocomplete-change',
  'D11/focus-replacement', 'D12/next-target-replacement', 'V01/hidden',
  'V01/transparent', 'V01/clipped', 'V01/offscreen', 'V02/readonly',
  'V02/disabled', 'V02/inert', 'V04/foreign-overlay', 'V05/forged-tag',
  'V05/forged-id', 'V06/hidden-after-approval', 'V07/maxlength', 'V08/edit-after-prepare',
  'S02/new-and-confirm', 'S03/current-new-confirm', 'S04/reset', 'S09/leading-zero',
  'S10/four-slots', 'S10/six-slots', 'S10/eight-slots', 'G02/select-first',
  'G02/select-second', 'G02/no-selection', 'G03/login-signup',
  'F15/spanish', 'F15/mixed-language', 'F15/negative-near-match',
  'F15/russian-table', 'F15/russian-registration', 'F15/captcha-row', 'F15/search-row',
  'F15/russian-tab-login', 'F15/russian-tab-tie', 'F15/tie-registration',
  'F16/fieldset-per-input', 'F16/newsletter-fieldset', 'F16/search-fieldset', 'F16/role-button-context',
  'F16/react-controlled-name', 'F16/react-placeholder-flip', 'F16/name-change',
  'P08/duplicate-rule-target', 'G10/ambiguous-identifiers', 'G10/explicit-identifier',
  'D03/unsupported-probe', 'D03/throwing-probe', 'D04/late-root', 'D04/focus-repair',
  'D08/move-between-groups', 'D08/slot-reassignment', 'D09/type-change',
  'D10/label-change', 'D13/unrelated-mutation-storm',
  'V08/existing-value', 'V08/explicit-overwrite', 'A14/action-change',
  'A14/submitter-change', 'G06/external-submitter',
  'F07/duplicate-shadow-ids', 'F09/reveal-in-place', 'F09/reveal-then-reclassify',
  'F14/sectioned', 'F14/webauthn-last', 'F14/webauthn-wrong-position',
  'G07/giant-form', 'G09/reauthentication', 'S01/single-new-password',
  'S12/recovery-code', 'S12/otp', 'S12/pin', 'S12/cvc', 'S12/postal-code',
  'D06/single-input-host', 'D07/multi-input-host', 'D16/canvas', 'D16/unsupported-custom',
  'F10/masked-authenticator',
  'S09/autocomplete-only', 'S09/label-2fa', 'S09/id-mfa', 'S09/data-form-type-otp',
  'S09/number-one-time', 'S09/numeric-heading', 'S09/code-inputmode', 'S09/code-no-shape',
  'S09/name-otp-heading', 'S09/name-totp', 'S09/authenticator-phone',
  'S10/five-slots', 'S10/seven-slots', 'S10/ten-slots', 'S10/hidden-csrf', 'S10/submit-input',
  'S10/numeric-heading', 'S10/mixed-type', 'S10/first-slot-autocomplete', 'S10/name-otp-slots',
  'S12/sms-resend', 'S12/authenticator-app', 'S12/totp-sms-fallback', 'S12/recovery-link',
  'S12/verify-phone', 'S12/zip-five-digit', 'S12/payment-security-code', 'S12/product-code-search',
  'S12/promo-code', 'S12/split-phone', 'S12/split-date', 'S12/pin-boxes',
  'S12/passcode-login', 'S12/passcode-autocomplete',
  'F05/floating-label', 'F11/lone-search', 'G04/lone-newsletter',
  'S05/lone-identifier', 'S05/lone-identifier-prefilled', 'S12/lone-coupon',
]);

export interface DetectionExpectation {
  readonly roles: Readonly<Record<string, FieldRole>>;
  readonly flow: AuthFlow;
  readonly sameGroup: readonly string[];
  readonly outsideGroup: readonly string[];
  readonly delivered?: boolean;
  readonly authenticator?: boolean;
}

export const initialExpectations: Readonly<Record<string, DetectionExpectation>> = {
  'F01/labeled': { roles: { user: 'username', password: 'current-password' }, flow: 'login', sameGroup: ['user', 'password'], outsideGroup: [] },
  'F05/floating-label': { roles: { user: 'username', password: 'current-password' }, flow: 'login', sameGroup: ['user', 'password'], outsideGroup: [] },
  'F11/lone-search': { roles: { q: 'other' }, flow: 'non-authentication', sameGroup: ['q'], outsideGroup: [] },
  'G04/lone-newsletter': { roles: { email: 'email-identifier' }, flow: 'non-authentication', sameGroup: ['email'], outsideGroup: [] },
  'S05/lone-identifier': { roles: { user: 'username' }, flow: 'identifier-first', sameGroup: ['user'], outsideGroup: [] },
  'S05/lone-identifier-prefilled': { roles: { user: 'username' }, flow: 'identifier-first', sameGroup: ['user'], outsideGroup: [] },
  'S12/lone-coupon': { roles: { coupon: 'other' }, flow: 'non-authentication', sameGroup: ['coupon'], outsideGroup: [] },
  'F02/opaque-identifiers': { roles: { x17: 'username', z42: 'current-password' }, flow: 'login', sameGroup: ['x17', 'z42'], outsideGroup: [] },
  'F04/external-labels': { roles: { user: 'username', password: 'current-password' }, flow: 'login', sameGroup: ['user', 'password'], outsideGroup: ['unrelated'] },
  'G04/newsletter-decoy': { roles: { user: 'username', password: 'current-password' }, flow: 'login', sameGroup: ['user', 'password'], outsideGroup: ['newsletter'] },
  'G05/external-owner': { roles: { user: 'username', password: 'current-password' }, flow: 'login', sameGroup: ['user', 'password'], outsideGroup: [] },
  'F10/masked-authenticator': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/leading-zero': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/autocomplete-only': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/label-2fa': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/id-mfa': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/data-form-type-otp': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/number-one-time': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/numeric-heading': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/code-inputmode': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/code-no-shape': { roles: {}, flow: 'non-authentication', sameGroup: ['otp'], outsideGroup: [] },
  'S09/name-otp-heading': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/name-totp': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S09/authenticator-phone': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S10/five-slots': { roles: { 'otp-0': 'otp-slot', 'otp-1': 'otp-slot', 'otp-2': 'otp-slot', 'otp-3': 'otp-slot', 'otp-4': 'otp-slot' }, flow: 'otp-challenge', sameGroup: ['otp-0', 'otp-1', 'otp-2', 'otp-3', 'otp-4'], outsideGroup: [] },
  'S10/seven-slots': { roles: { 'otp-0': 'otp-slot', 'otp-1': 'otp-slot', 'otp-2': 'otp-slot', 'otp-3': 'otp-slot', 'otp-4': 'otp-slot', 'otp-5': 'otp-slot', 'otp-6': 'otp-slot' }, flow: 'otp-challenge', sameGroup: ['otp-0', 'otp-1', 'otp-2', 'otp-3', 'otp-4', 'otp-5', 'otp-6'], outsideGroup: [] },
  'S10/ten-slots': { roles: Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`otp-${n}`, 'otp-slot'])) as Record<string, FieldRole>, flow: 'otp-challenge', sameGroup: Array.from({ length: 10 }, (_, n) => `otp-${n}`), outsideGroup: [] },
  'S10/hidden-csrf': { roles: { 'otp-0': 'otp-slot', 'otp-1': 'otp-slot', 'otp-2': 'otp-slot', 'otp-3': 'otp-slot', 'otp-4': 'otp-slot', 'otp-5': 'otp-slot' }, flow: 'otp-challenge', sameGroup: ['otp-0', 'otp-1', 'otp-2', 'otp-3', 'otp-4', 'otp-5'], outsideGroup: [] },
  'S10/submit-input': { roles: { 'otp-0': 'otp-slot', 'otp-1': 'otp-slot', 'otp-2': 'otp-slot', 'otp-3': 'otp-slot', 'otp-4': 'otp-slot', 'otp-5': 'otp-slot' }, flow: 'otp-challenge', sameGroup: ['otp-0', 'otp-1', 'otp-2', 'otp-3', 'otp-4', 'otp-5'], outsideGroup: [] },
  'S10/numeric-heading': { roles: { 'otp-0': 'otp-slot', 'otp-1': 'otp-slot', 'otp-2': 'otp-slot', 'otp-3': 'otp-slot', 'otp-4': 'otp-slot', 'otp-5': 'otp-slot' }, flow: 'otp-challenge', sameGroup: ['otp-0', 'otp-1', 'otp-2', 'otp-3', 'otp-4', 'otp-5'], outsideGroup: [] },
  'S10/first-slot-autocomplete': { roles: { 'otp-0': 'otp-slot', 'otp-1': 'otp-slot', 'otp-2': 'otp-slot', 'otp-3': 'otp-slot', 'otp-4': 'otp-slot', 'otp-5': 'otp-slot' }, flow: 'otp-challenge', sameGroup: ['otp-0', 'otp-1', 'otp-2', 'otp-3', 'otp-4', 'otp-5'], outsideGroup: [] },
  'S10/mixed-type': { roles: {}, flow: 'non-authentication', sameGroup: ['otp-0', 'otp-1', 'otp-2', 'otp-3', 'otp-4', 'otp-5'], outsideGroup: [] },
  'S10/name-otp-slots': { roles: { 'otp-0': 'otp-slot', 'otp-1': 'otp-slot', 'otp-2': 'otp-slot', 'otp-3': 'otp-slot', 'otp-4': 'otp-slot', 'otp-5': 'otp-slot' }, flow: 'otp-challenge', sameGroup: ['otp-0', 'otp-1', 'otp-2', 'otp-3', 'otp-4', 'otp-5'], outsideGroup: [] },
  'S12/sms-resend': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [], delivered: true },
  'S12/authenticator-app': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [], authenticator: true },
  'S12/totp-sms-fallback': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [], delivered: true, authenticator: true },
  'S12/recovery-link': { roles: { otp: 'otp' }, flow: 'otp-challenge', sameGroup: ['otp'], outsideGroup: [] },
  'S12/verify-phone': { roles: { phone: 'other' }, flow: 'non-authentication', sameGroup: ['phone'], outsideGroup: [] },
  'S12/zip-five-digit': { roles: { zip: 'other' }, flow: 'non-authentication', sameGroup: ['zip'], outsideGroup: [] },
  'S12/payment-security-code': { roles: { cvc: 'other' }, flow: 'non-authentication', sameGroup: ['cvc'], outsideGroup: [] },
  'S12/product-code-search': { roles: { q: 'other' }, flow: 'non-authentication', sameGroup: ['q'], outsideGroup: [] },
  'S12/promo-code': { roles: { promo: 'other' }, flow: 'non-authentication', sameGroup: ['promo'], outsideGroup: [] },
  'S12/split-phone': { roles: {}, flow: 'non-authentication', sameGroup: ['p1', 'p2', 'p3'], outsideGroup: [] },
  'S12/split-date': { roles: {}, flow: 'non-authentication', sameGroup: ['d1', 'd2', 'd3'], outsideGroup: [] },
  'S12/pin-boxes': { roles: { pin0: 'pin', pin1: 'pin', pin2: 'pin', pin3: 'pin' }, flow: 'non-authentication', sameGroup: ['pin0', 'pin1', 'pin2', 'pin3'], outsideGroup: [] },
  'S12/passcode-login': { roles: { user: 'username', pass: 'current-password' }, flow: 'login', sameGroup: ['user', 'pass'], outsideGroup: [] },
  'S12/passcode-autocomplete': { roles: { user: 'username', pass: 'current-password' }, flow: 'login', sameGroup: ['user', 'pass'], outsideGroup: [] },
};

export function variantState(id: ScenarioId, variant: string): 'executable' | 'planned' {
  return executableVariants.has(`${id}/${variant}`) ? 'executable' : 'planned';
}
