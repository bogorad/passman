# Password-manager extensions: form detection research and implementation blueprint

**Research date:** September 5, 2026  
**Target:** a shared implementation with separately packaged Firefox and Chrome extensions  
**Deliverable:** source-grounded research, design decisions, implementation contracts, and a regression-test specification

## Executive conclusion

Build **one browser-independent detection and classification core**, two thin browser adapters, and a separate credential-release policy engine. Do not construct the new product by merging every permissive selector found in existing extensions.

The important distinction is:

```text
A control exists → it is editable → its semantic role is understood
→ it belongs to a particular authentication flow
→ this credential is authorized for this document and frame
→ the user selected this operation → the live target is still valid
→ fill only the approved fields
```

Most compatibility tricks improve one link in that chain. None should silently remove the other links. Bitwarden's design explicitly separates observation from permission to fill; KeePassXC-Browser distinguishes password, username-only, and OTP candidates; Proton Pass combines field and form classification. These are complementary ideas, not competing single-algorithm solutions. [BW-design] [KXC-fields] [Proton-fathom]

The recommended system combines semantic HTML parsing, local structural grouping, role-specific scoring, focus-anchored selection, incremental discovery, shadow-tree support, declarative site exceptions, and user-defined mappings. Origin authorization and credential handling must remain outside the scoring model.

**Research coverage:** this report catalogs **34 named extensions or historical implementations**, plus related libraries and explicitly unresolved candidates. It directly examines detector, filler, or detection-lifecycle code for **20 extension implementations**, with additional code inspection of the Locust library and Uno's dependency declaration. Other entries have narrower repository/documentation evidence. This is a broad census, **not a provably exhaustive list of every fork ever published**, and not a completed security audit of every listed product.

**Important limits:** no extension was installed or exercised against live accounts; no accuracy or performance benchmark was run. Most source URLs point to moving branches, not immutable commits or proven store-release equivalents. Individual file inspections do not establish all behavior of the surrounding product. The implementation blueprint below is an original engineering proposal, not a claim that any existing manager already implements every requirement.

## Contents

1. [Scope and evidence rules](#1-scope-and-evidence-rules)
2. [Extension inventory](#2-extension-inventory)
3. [Source-level findings](#3-source-level-findings)
4. [Mechanisms to combine—and shortcuts to reject](#4-mechanisms-to-combineand-shortcuts-to-reject)
5. [Shared architecture and data contracts](#5-shared-architecture-and-data-contracts)
6. [Discovery, grouping, and classification](#6-discovery-grouping-and-classification)
7. [Credential authorization and safe filling](#7-credential-authorization-and-safe-filling)
8. [Multi-step flows, capture, and updates](#8-multi-step-flows-capture-and-updates)
9. [Chrome and Firefox implementation requirements](#9-chrome-and-firefox-implementation-requirements)
10. [Regression and adversarial test specification](#10-regression-and-adversarial-test-specification)
11. [Build sequence and acceptance gates](#11-build-sequence-and-acceptance-gates)
12. [Licensing, reproducibility, and remaining uncertainty](#12-licensing-reproducibility-and-remaining-uncertainty)
13. [Source register](#13-source-register)

---

# 1. Scope and evidence rules

## 1.1 What counts

The inventory includes browser-based vault clients; browser companions to native managers such as KeePass and `pass`; and deterministic password managers that regenerate site-specific passwords. Historical extensions are retained where they explain the ancestry of still-useful techniques. A library is discussed as a library, not counted as an additional extension.

A server supporting an existing browser client is not another detector. A desktop-only password manager is not automatically a browser extension. A public repository, a free price, and an open-source server do not independently prove that a particular extension is open source.

The browser columns below identify the project's documented target or historical target. They **do not certify present store availability, support for every current browser version, or reproducibility of a released binary**.

## 1.2 Evidence grades

| Grade | Meaning | What can be concluded |
|---|---|---|
| **A** | Relevant detector, filler, or lifecycle implementation was read. | Specific observed behavior in named files; not a whole-product audit. |
| **B** | Official repository, documentation, release notes, or dependency evidence; core detector not inspected. | Existence, declared integration, documented behavior or ancestry only. |
| **C** | Candidate, inaccessible original source, or unresolved license/build status. | A research lead, not a confirmed fully open implementation. |

“Not observed” means **unknown**, not “unsupported.” A library dependency establishes a dependency, not that every available library feature is used. A source comment is evidence of the author's intent, not proof that the implementation meets that intent.

For source-derived risks, the wording deliberately distinguishes **an unsafe-looking local pattern that requires testing** from a demonstrated vulnerability. No new product vulnerability is claimed here.

## 1.3 How to use this report

A builder should start with Sections 5–11, then use Section 3 to understand the provenance and tradeoffs of individual techniques. The source register links directly to the examined files, not just product homepages. Implement the requirements against a controlled fixture corpus before testing real sites with test accounts.

Read license information as an initial source-reuse checkpoint. Exact file headers, dependency licenses, exceptions, and the chosen upstream commit still need verification before incorporating upstream code.

# 2. Extension inventory

**C = Chrome/Chromium; F = Firefox; H = historical target; ? = not established in this review.** License names are repository-level observations unless qualified. “Verify” means the exact applicable license was not established, not that the project is necessarily proprietary.

| # | Extension / implementation | Browser target | Evidence | License / boundary | Principal relevance |
|---:|---|---|---|---|---|
| 1 | Bitwarden | C, F | A | GPLv3 default; separately licensed subtree | Discovery lifecycle, caches, targeting rules, fill authorization design. [BW-repo] [BW-license] |
| 2 | KeePassXC-Browser | C, F | A | GPLv3 | Field pairing, OTP groups, visibility, custom mappings. [KXC-repo] [KXC-license] |
| 3 | Proton Pass | C, F | A | GPLv3 repository; verify copied subtree | Fathom-based field and form classification. [Proton-repo] [Proton-license] |
| 4 | Passbolt | C, F | A | AGPLv3; inspected styleguide headers allow later versions | Selectors, shadow-root services, focus recovery, modern detection changes. [Passbolt-repo] [PB-selector] |
| 5 | PassFF | F | A | GPLv2 repository license | Attribute and label scoring; configurable field roles. [PassFF-repo] [PassFF-license] |
| 6 | Browserpass | C, F | A | ISC | Login-form preference, focus anchoring, replacement after focus. [Browserpass-repo] |
| 7 | gopassbridge | C, F | A | MIT | Ordered aliases and focused-field/form fallbacks. [Gopass-repo] |
| 8 | Kee, formerly KeeFox | C, F | A | AGPLv3 | Matching stored entry fields to page fields; overwrite policy. [Kee-repo] [Kee-license] |
| 9 | KeeWeb Connect | C, F | A | MIT | Explicit, focused-field insertion and next-password pairing. [KeeWeb-repo] |
| 10 | AliasVault | C, F | A | AGPLv3 | Rich form discovery and custom-component metadata. [Alias-repo] |
| 11 | Psono | C, F | A | Apache-2.0 | Shadow-root traversal and mutation scheduling. [Psono-repo] [Psono-license] |
| 12 | Passky | C, F | A | GPLv3 | Compact weighted field scoring; useful counterexamples. [Passky-repo] |
| 13 | Nextcloud Passwords browser extension | C, F | A | GPLv3 | Form ownership heuristics and site-specific paste adapters. [NCPasswords-repo] |
| 14 | Nextcloud Passman browser extension | C, F | A | AGPLv3 | Legacy form manager within a newer extension architecture. [Passman-repo] |
| 15 | Buttercup browser extension | C, F; archived | A | MIT | Locust integration and polling/target reuse. [Buttercup-repo] [Buttercup-license] |
| 16 | Padloc extension | C, F source project | A | AGPLv3 | Deliberately narrow focused-control fill. [Padloc-repo] [Padloc-license] |
| 17 | OneKeePass Browser | C, F | A | GPLv3 | Form grouping, username-only pages, visibility and component handling. [OneKeePass-repo] |
| 18 | PearPass browser extension | C; F not verified | A | Apache-2.0 | Simple field/label matching and event-driven UI. Development marked paused. [Pear-repo] [Pear-license] [Pear-status] |
| 19 | Tusk | C, F | A | MIT | Focus/adjacency and password-only fallback. README documents a revival. [Tusk-repo] [Tusk-license] |
| 20 | KeePassHelper / KeePass–MacPass Helper | C, F | B | MPL-2.0 | Native-manager companion; separate v2/v3 code trees. [Helper-repo] |
| 21 | chromeIPass | C, H | B | GPLv3 | Historical KeePassHTTP family. [PassIFox-repo] |
| 22 | PassIFox | F, H | B | GPLv3 | Firefox implementation in the same historical family. [PassIFox-repo] |
| 23 | KeePassHttp-Connector | C, F, H | B | GPLv3 | Deprecated fork; repository archived August 15, 2018. [HTTPConnector-repo] |
| 24 | Legacy TeamPass-Browser, koios-sh | C, F, H | B | GPLv3 | Documented KeePassXC-Browser ancestry; do not confuse with new TeamPass add-on. [TeamPass-old] [TeamPass-old-license] |
| 25 | Passit | C, F | B | Exact frontend license needs verification | Official release documents Browserpass-derived autofill. [Passit-repo] [Passit-autofill] [Passit-firefox] |
| 26 | Firefox Lockwise add-on | F, H | B | MPL-2.0 | Historical Firefox credential UI; not evidence of a portable standalone detector. [Lockwise-repo] [Lockwise-license] |
| 27 | Mitro | C, F, H | C | Original source retrieval incomplete | Historical family; available mirror and continuation are evidence, not a current-service recommendation. [Mitro-mirror] [Passopolis-repo] |
| 28 | Passopolis extensions | C, F, H | B | Exact license/build verification needed | Documented continuation of Mitro extension code. [Passopolis-repo] |
| 29 | LessPass | C, F | B | GPLv3 | Deterministic manager; documented keyboard/copy/paste workflow. [LessPass-repo] [LessPass-license] |
| 30 | PasswordMaker Pro, passwordmaker/chrome-passwordmaker | C, F | A | LGPLv3 | Popup-triggered scanning and generated-password injection. [PMPro-repo] |
| 31 | PasswordMaker, mpcomplete implementation | C | B | LGPLv3 repository declaration | Separate implementation, not automatically the same detector as Pro. [PM-mpcomplete] |
| 32 | PasswordMaker, emersion implementation | WebExtension; verify individual targets | B | MIT | Another implementation of the generation family; detector uninspected. [PM-emersion] |
| 33 | Master Password for browsers, ttyridal | C, F | B | GPLv3 | Deterministic manager; old Chrome repository consolidated into this project. [MasterPassword-repo] |
| 34 | Uno open-source browser extension | C, F build instructions | B | MIT | Declares `@withuno/locust` 0.4.7; downstream fork requires separate analysis. [Uno-repo] [Uno-license] [Uno-package] |

**Definitive coverage:** 20 extension implementations have relevant code inspected (rows 1–19 and 30), plus the Locust library. The other 14 inventory entries have narrower evidence. A reusable library is not counted as another extension.

## 2.1 Related software, exclusions, and unresolved candidates

**Locust** belongs in the technical analysis but not the extension count. Buttercup imports it; Uno declares its own fork. The original and fork must not be treated as byte-identical. [Buttercup-detection] [Locust-repo] [Uno-package]

**Vaultwarden** is not counted as an additional form detector merely because an existing Bitwarden client can connect to it. Likewise, native bridges and server projects do not become new browser detectors simply by providing credential storage.

**Dashlane's public source release** is excluded from the confirmed fully open-source extension set here. Its announcement describes a partial transparency release with components omitted; public visibility does not establish a complete independently buildable open-source extension. This is not a claim that its published files contain no useful ideas. [Dashlane-public]

**The newer official TeamPass extension** is a different artifact from the historical koios-sh project. The official site describes a professional add-on, but this review did not establish its extension-source license. Charging money is not itself evidence of a proprietary license. Do not transfer the server's open-source status to the extension without checking. [TeamPass-new]

**PassWall and Passwork** remain unresolved discovery leads rather than verified additional implementations in this report. Searches for PassWall also return unrelated networking software; the desktop repository alone does not establish a browser extension. No detector behavior is attributed to either candidate.

A complete future census should also track removed store listings, renamed repositories, archived forks, and separately licensed product generations. None of these should be inferred from the name of a current server product.

# 3. Source-level findings

For each implementation, **Observed** describes inspected code or explicitly attributed documentation. **Builder decision** is this report's recommendation. Source-file links are defined in Section 13.

## 3.1 Bitwarden: treat detection as a lifecycle, not a selector

**Observed.** The autofill design separates monitoring from filling, makes page-load fill opt-in, requires live document/frame checks, and serializes collection and filling per frame. Retry is intended for an authorized matching credential that has no accepting field yet—not for a trust rejection or a completed fill. [BW-design]

The collection service keeps element maps, mutation/intersection observers, batched attribute handling, shadow-host hydration state, and bounded work. Its targeting-rule states distinguish unavailable data, heuristic handling, explicit blocking, and targeted matches. It identifies its own UI through object identity rather than trusting a page-spoofable tag. This review inspected the service's collection/lifecycle setup, not every downstream scoring path. [BW-collect]

A separate lifecycle design makes start/stop reversible, destruction terminal, and navigation/disconnect meaningful state changes. The smaller page-load content script also contains polling and limited retry logic; that file alone is not the complete current architecture. [BW-lifecycle] [BW-autofiller]

**Builder decision.** Adopt a document-scoped state machine, explicit cancellation, fresh authorization, and targeted retry reasons. Never interpret “a field appeared” as permission to release a password. Implement data-rule states as a discriminated union, not an ambiguous empty array. Test extension reload and background restart as normal events.

## 3.2 KeePassXC-Browser: combine ownership, sequence, OTP topology, and overrides

**Observed.** The field module pairs a password with a preceding username candidate, uses form ownership, and reconciles replaced elements. Username-only detection can use configuration or username/email autocomplete semantics. Saved-login selection distinguishes `new-password`. OTP detection is separate and includes segmented controls, numeric hints, one-character limits, and exceptions. Visibility includes geometry and point-based checks that accommodate an associated label. Custom mappings use XPath and attribute fingerprints, with geometric fallbacks. Search-like controls are filtered. [KXC-fields]

The form module also searches beyond an ordinary submit input, considering other button-like controls. This is an affordance-detection mechanism, not proof that clicking the control is safe. [KXC-form]

**Builder decision.** Adopt logical pairing and OTP grouping, but keep them local to one authorized group. Prefer semantic fingerprints over coordinates; geometry is fragile after responsive layout changes. Add explicit registration/change/reset classification instead of relying on password counts. Keep user mappings exact-origin scoped and require a unique live match.

## 3.3 Proton Pass: field models and form models are different jobs

**Observed.** The inspected Fathom module uses rules, feature scores, coefficients, biases, and interaction terms. It derives field candidates and form/container features separately, including login, registration, password-change, and recovery classifications. The inspected thresholding permits more than one form label; it is not simply a single exclusive enum. It recognizes semantic containers beyond `<form>`, traverses shadow-host ancestry, separates hidden-username context, and distinguishes role-appropriate input types. Processed/prediction state can be reset. [Proton-fathom]

**Builder decision.** Use a layered classifier and an explicit ambiguity result. Do not assume that a model score is a calibrated probability, or that copying an upstream threshold reproduces upstream quality. The source establishes a feature-based classifier, not a neural network or a particular training dataset. Start with explainable rules; introduce a locally executed learned model only when the fixture corpus can demonstrate a measurable advantage. Never let a model override origin policy.

## 3.4 Passbolt: selectors plus dedicated shadow-DOM infrastructure

**Observed.** The selector module has separate username, password, and OTP selectors. Username candidates include localized terms and site exceptions. Password candidates include revealed text fields carrying password-related metadata. OTP rules include autocomplete, numeric-length/pattern hints, and containers with multiple neighboring OTP inputs. Broad substring rules and six-digit shapes are signals, not conclusive semantics. [PB-selector]

The call-to-action discovery code combines ordinary-document matches, accessible same-domain iframe matches, and shadow-root matches; it removes nested duplicates in its ordinary-DOM result. The shadow resolver first tries directly exposed roots, then the extension capability for selected host candidates. The query service walks composed ancestry, including slots, with cycle/depth guards. [PB-cta] [PB-shadow-resolver] [PB-shadow-query]

The focus-healing service examines the composed event path, invalidates caches when previously unseen roots appear, and notifies subscribers to rediscover fields. This addresses components created after initial scanning. [PB-focus]

**Version caution.** The August 20, 2026 release added the shadow-related services. Firefox version 5.15.1, released August 25, narrowed detection after broader scanning triggered Firefox ESR tab crashes. An older FAQ saying shadow DOM or iframes do not work must not override newer source/release evidence. The fetched manager file also had older cached content, so it was not used to claim one consistent current runtime across all files. [PB-releases] [PB-firefox-versions] [PB-faq]

**Builder decision.** Adopt bounded root discovery and focus-triggered repair. Test ESR separately. Do not scan every element indiscriminately or assume “more DOM access” is always a harmless improvement.

## 3.5 PassFF: make ambiguous attributes compete across roles

**Observed.** The page module evaluates configured attributes and labels for login, password, and OTP roles. Exact matches outrank substrings; early attributes receive greater weight. A password-type baseline of 19 can lose to an exact OTP attribute score of 20. It traverses accessible shadow roots and debounces mutation handling. Additional fields can be mapped by identifiers or labels. The filler emits a broad synthetic event sequence. [PassFF-page]

**Builder decision.** Preserve competing role evidence: a masked OTP must not automatically become an account password. Replace unstructured substring accumulation with a tokenized, auditable feature representation. Do not copy the event storm, and do not assign a saved password to every masked control. Keep configuration capable of resolving a site's ambiguity without making a global rule more permissive.

## 3.6 Browserpass: focus can be a locator, but it can also mutate the page

**Observed.** Browserpass ranks username-related selectors and prefers login-marked forms, especially ones containing passwords. It can use the focused field and its form, supports an identifier-only path, and applies visibility/geometry checks. Crucially, it can focus/click a target and then requery because the site may replace the input. The inspected filler also truncates to `maxlength`, writes a value attribute, and uses broad event simulation. [Browserpass-inject]

**Builder decision.** Adopt re-resolution after focus, but bind the replacement to the same approved role, group, and document. Reject silent password truncation and avoid adding secret values to serialized markup. A requery must not silently select a different login widget. Multiple passwords should trigger flow classification, not merely a “do not submit” fallback.

## 3.7 gopassbridge: ordered fallbacks are understandable but need stronger boundaries

**Observed.** The content script uses ordered exact/partial ID and name aliases, then more generic fallbacks. It considers the focused control, form relationships, tab order, and visible password candidates. Its iframe filtering includes a string-prefix origin comparison, and filling writes both property/attribute values with repeated synthetic events. [Gopass-content]

**Builder decision.** Keep an explicit fallback ladder so failures are explainable. Replace origin string-prefix matching with canonical URL-origin policy; a shared textual prefix is not an origin identity. Do not use this local pattern to assert an exploitable whole-product vulnerability without testing its surrounding authorization. Restrict tab-order reasoning to an already selected group, and do not serialize passwords into attributes.

## 3.8 Kee: match entry fields and page fields as a constrained assignment

**Observed.** Form collection considers multiple control types and limits field enumeration. A nearby username guess in `formsUtils.ts` is explicitly a display heuristic; it should not be reported as the actual fill matcher. [Kee-forms]

The fill implementation scores compatible stored-field/page-field pairs using identifiers, names, visibility, and type-specific information. It sorts candidate pairings and greedily consumes rows and columns, preventing one field from being assigned repeatedly. It also considers user edits and configuration governing existing values. [Kee-fill]

**Builder decision.** Represent assignment explicitly rather than independently selecting the “best username” and “best password” from the entire document. For small groups, use an actual maximum-weight constrained assignment or exhaustive bounded search; a greedy matcher is not automatically optimal. Preserve user edits unless the selected operation explicitly permits replacement. Keep display-name heuristics out of security and fill authorization.

## 3.9 KeeWeb Connect: a narrow manual path is a useful fallback

**Observed.** The content-page implementation checks the extension sender and expected page URL. It anchors on the focused input; a focused password stands alone, while another focused input may pair with the next password. Searches use form elements when available and limit formless traversal. It writes the value and emits input/change events, with optional submit handling. [KeeWeb-content]

**Builder decision.** Include “fill this selected field” separately from automatic login recognition. A manual operation can rescue unusual sites without globally weakening heuristics. Still revalidate the field after popup interaction and match the browser's actual document/frame identity. Protocol compatibility with another password manager does not establish that their detectors are shared.

## 3.10 AliasVault: derive metadata from custom components carefully

**Observed.** The detector begins from interaction context, searches form/dialog or authentication-like containers, handles shadow boundaries, caches information, and bounds large candidate sets. It recognizes username/email/TOTP-only contexts. It tokenizes identifiers and avoids using generic CSS classes as indiscriminate negative evidence. For a custom shadow component containing exactly one input, it can borrow host metadata and a slotted label. It also examines hidden/honeypot-like signals. [Alias-detector]

The field-pattern module separates password hints from OTP/MFA/verification exclusions and incorporates localized patterns. [Alias-patterns]

**Builder decision.** Adopt the single-input host-metadata rule. For a component with multiple internal fields, host labels are group context, not an instruction to give every field the same role. Keep semantic classification separate from visibility; a clicked or transitioning component may deserve rescanning but not immediate secret release. Do not let CSS utility names such as animation or layout classes contaminate role inference.

## 3.11 Psono: observe the roots you actually discover

**Observed.** The content worker traverses accessible shadow roots, tracks interaction context, and contains form/capture and overlay code. The reviewed portions do not establish every password-selection rule. [Psono-worker]

The base content script batches DOM-change callbacks on a roughly 300 ms schedule, tracks observed roots in a weak collection, and discovers shadow roots on added nodes. Its shown observer configuration includes child-list, subtree, and character-data changes, but not attribute changes. That is a limitation of this inspected module, not proof that no other Psono path handles them. [Psono-base]

**Builder decision.** Keep per-root observers and bounded batching. Add relevant attribute invalidation explicitly, including `type`, `autocomplete`, disabled/read-only status, ownership, and label references. Do not treat page-overlay manipulation or maximum z-index as a complete protection for trusted credential selection.

## 3.12 Passky: compact scores reveal why grouping and hard constraints matter

**Observed.** The script walks inputs, shadow roots, and accessible iframe documents. It scores usernames and passwords separately, rewarding semantic hints and penalizing registration/new/confirmation names. It independently retains global maximum candidates rather than first building a shared form group. Visibility checks include CSS, geometry, opacity, pointer events, and viewport position. Filling uses a native value setter and events. [Passky-content]

The inspected manifest does not inject into all frames; its own traversal therefore matters for what the top-frame script can reach. [Passky-manifest]

**Builder decision.** Reuse the idea of positive and negative evidence, not the global independent maxima. Add fixtures with login and newsletter forms side by side. Treat an explicit new-password role as incompatible with a saved-current-password operation, not merely a penalty that enough unrelated hints can overcome. Cross-origin frame support requires permitted per-frame execution, not top-document recursion alone.

## 3.13 Nextcloud Passwords: useful fallback ladder, weak “secure” naming

**Observed.** `FormService` discovers password controls, filters fake/hidden-looking names, and uses a nearest ancestor form. Username selection considers common metadata, input types, and preceding text fields. It also looks for submit controls, including buttons linked with a `form` attribute. A local “secure” flag tests whether the method is not GET; that flag does not establish origin trust or transport security. Formless passwords are returned separately. [NCPasswords-forms]

The generic paste adapter applies custom fields and supports preserving existing values in passive operation. The source tree also contains separate site-specific adapters. [NCPasswords-paste] [NCPasswords-adapters]

**Builder decision.** Preserve the fallback ladder and declarative overrides, but use native form ownership rather than ancestor search alone. Rename policy concepts precisely: submission method, transport, origin authorization, visibility, and user approval are different properties. A POST form can still send a password somewhere unauthorized.

## 3.14 Nextcloud Passman: do not mistake a modern shell for a new detector

**Observed.** The current content entry point delegates through a remote-call layer to a `LegacyFormManagerService`; inspecting only the UI would miss the detector. [Passman-entry] [Passman-remote]

That service enumerates document forms, finds input roles using types/names/autocomplete, searches backward for usernames, and separately handles email and OTP hints. Its generic field helper rejects groups above three matching candidates. The fill path preserves nonempty controls but can put the same supplied password into multiple collected password fields without distinguishing old/new roles inside that module. [Passman-legacy]

**Builder decision.** Keep empty-field preservation and local structure, but replace blanket password filling with flow-specific assignments. A password-change form needs two different secret roles. A three-field limit must be an explicit uncertainty or performance policy, not a hidden assumption that every larger form is irrelevant. Treat the current rewrite and legacy branches as different audit targets.

## 3.15 Buttercup and Locust: reusable target objects, not a universal safe detector

**Observed.** Buttercup calls Locust's login-target discovery, periodically refreshes targets, skips already attached targets, and associates UI/fill behavior with target objects. Its repository was archived June 26, 2025. [Buttercup-detection] [Buttercup-repo]

Locust's input module ranks username, password, and OTP candidates using selector/pattern information from serialized element markup. Visibility adds a score bonus; it is not, in that function, an unconditional exclusion. Existing values reduce scores. A surrounding validator may add constraints, so the scoring function alone does not establish final product behavior. [Locust-inputs]

**Builder decision.** Adopt a stable `AuthGroup`/target abstraction, but compute structured metadata instead of scoring arbitrary `outerHTML`. Do not leak diagnostic scores into page-visible attributes in production. Make current visibility a release-time requirement rather than something stronger metadata can outweigh. A polling implementation is useful as a simple reference, not the preferred final scheduling design.

## 3.16 Padloc: generic focused-field fill is not login classification

**Observed.** The extension recursively resolves the active element through accessible shadow roots. Its fillable-input predicate allows several text-like and structured types, including search and URL controls. The operation fills the active input and emits synthetic keyboard/input/change events. This is an explicit generic-field mechanism, not evidence of broad login-form classification. [Padloc-content]

**Builder decision.** Retain an explicit single-field mode, but label the operation by the data being released. Selecting a password for a search field should require a deliberate exceptional action, not inherit authorization from generic editability. Do not advertise generic focus insertion as automatic login detection. Avoid unnecessary keyboard-event simulation.

## 3.17 OneKeePass Browser: useful component handling, with fallback limits

**Observed.** The inspected module uses native form ownership, username-only heuristics, visibility checks, and form classification. It recognizes password-only and multiple-form situations, but its formless fallback is narrower and includes a site exception. It deliberately declines pages identified as Flutter/canvas implementations rather than showing a misleading fill affordance. Filling uses a native setter and input/change events. Hit testing traverses shadow hosts and accepts associated labels; its own-overlay exclusion uses a tag-name prefix. [OneKeePass-fields]

**Builder decision.** Adopt explicit “unsupported control technology” outcomes and label-aware geometry checks. Do not accept a page-spoofable prefix as proof that an overlay belongs to the extension; keep object references. Do not generalize a hard-coded site exception into a platform rule. Test mixed login/signup groups, because selecting only the first classification loses information. The desktop integration is described as alpha; this report does not certify production maturity. [OneKeePass-alpha]

## 3.18 PearPass: label fallback is useful; document-global first-match is not enough

**Observed.** `findLoginForms` accepts a native form containing a username or password candidate. The separate `getField` helper searches inputs/selects for keyword substrings in name, ID, autocomplete, or placeholder; failing that, it resolves nested labels or `for` references. It returns the first match in the document. The content entry point wires focus/click handling and separate login/identity/card fill operations. [Pear-findforms] [Pear-getfield] [Pear-content]

**Builder decision.** Use explicit label association as an independent evidence source. Scope matching to a selected group before choosing the first candidate; do not let a checkout, newsletter, or unrelated identity form win. Keep identity and card fields out of saved-password role inference. The official site currently marks development paused, and the reviewed download page establishes Chromium-family distribution, not Firefox support. [Pear-status] [Pear-download]

## 3.19 Tusk: focus priority and adjacency need semantic constraints

**Observed.** The injected script first builds a focus-based pair using neighboring inputs, then scans visible controls for username/password pairs and password-only fallbacks. Consecutive password controls can suppress a presumed registration pair. Its local frame check compares hostnames/protocols with a small exception list; it is not a canonical full-origin comparison. Filling uses property assignment and delayed synthetic events. The current repository README describes renewed development, so older descriptions of abandonment are not sufficient. [Tusk-inject] [Tusk-repo]

**Builder decision.** Let focus select a group, not invent the neighboring control's role. Add checkboxes, search boxes, OTPs, and unrelated inputs between username and password in tests. Preserve password-only reauthentication, but classify multiple passwords explicitly. Canonical origin checks include the port and an explicit embedding policy; do not copy a hostname-only shortcut.

## 3.20 PasswordMaker Pro: generated credentials still need careful target selection

**Observed.** The popup checks for fields using broad type/name/autocomplete regexes, then injects a fill function into accessible frames. The fill function selects the first visible, empty username-like and password-like inputs and emits input/change/keyup events. It does not first construct one shared authentication group. The manifest uses MV3, scripting, and active-tab-related permissions rather than a static always-running content script. [PMPro-popup] [PMPro-manifest]

**Builder decision.** Distinguish generated-password operations from saved-password operations, but apply the same field/origin safeguards. Do not broadcast secret-bearing arguments to every accessible frame just because collection used all-frame discovery. In a stateless manager, generation parameters and master-secret protection are a separate design problem from recognizing the target form.

## 3.21 Remaining implementations: what is and is not established

| Implementation | Established evidence | Detector conclusion and builder treatment |
|---|---|---|
| KeePassHelper | Native-manager extension with Chrome/Firefox targets and separate source generations. [Helper-repo] | Core matching code was not inspected. Do not infer KeePassXC heuristics merely from backend compatibility. Pin and inspect the intended v3 build before adopting code. |
| chromeIPass | Chrome code exists in the historical PassIFox repository. [PassIFox-repo] | Historical ancestry only. Do not assume present compatibility or native-messaging security. |
| PassIFox | Separate Firefox implementation exists in the same repository. [PassIFox-repo] | Shared repository does not prove identical field matching across browsers. |
| KeePassHttp-Connector | Documented fork, deprecated and archived. [HTTPConnector-repo] | Useful lineage reference, not a recommended new bridge architecture. |
| Legacy TeamPass-Browser | README identifies KeePassXC-Browser as its base. [TeamPass-old] | Ancestry is verified; exact retained heuristics and later divergence are not. |
| Passit | Release 1.11 says extension autofill was rebuilt on Browserpass. [Passit-autofill] | Attribute the historical reuse, not current Browserpass feature parity. Exact reused revision is unresolved. |
| Firefox Lockwise | Historical source and MPL license are available. [Lockwise-repo] [Lockwise-license] | No portable standalone form-detector behavior was verified. Do not confuse browser-native integration with ordinary extension capability. |
| Mitro | Mirror and continuation establish a historical extension family. [Mitro-mirror] [Passopolis-repo] | Original-source retrieval was insufficient for a code-level detector account. |
| Passopolis | Repository explicitly continues Mitro's extensions; build caveats are documented. [Passopolis-repo] | No current reproducible build or detector behavior was established. |
| LessPass | Documented workflow involves focusing a field, generating, copying, and pasting. [LessPass-repo] | Do not invent an automatic classifier. Manual workflows inform fallback UX, not heuristic extraction. |
| mpcomplete PasswordMaker | Separate public implementation and declared LGPL license. [PM-mpcomplete] | Generation-family membership does not establish Pro's detector behavior. |
| emersion PasswordMaker | Separate MIT WebExtension implementation. [PM-emersion] | Core detector and precise current browser support were not inspected. |
| ttyridal Master Password | Browser implementation and consolidation of the older Chrome project are documented. [MasterPassword-repo] | No detailed detector claim; generation algorithm and site matching require separate review. |
| Uno | Package declares `@withuno/locust` version 0.4.7. [Uno-package] | Library ancestry is proven, not runtime use of every feature. Audit the fork before borrowing original-Locust behavior. |

The table deliberately preserves gaps instead of filling them with plausible descriptions. These projects contribute to the census; only verified mechanisms contribute to the implementation recommendations.

# 4. Mechanisms to combine—and shortcuts to reject

## 4.1 Evidence-to-design map

This is a map of **observed examples**, not a feature-completeness scorecard. A missing project name is not a claim that it lacks the mechanism.

| Mechanism | Useful observed examples | Required treatment in the new design |
|---|---|---|
| Semantic autocomplete roles | KeePassXC, Proton, PassFF, Passky | Parse tokens; distinguish explicit semantics from loose keyword hints. |
| Identifier/label weighting | PassFF, AliasVault, Passbolt, PearPass | Normalize structured metadata; keep exact and partial matches separate. |
| Form and flow classification | Proton; OneKeePass integration | Preserve multiple hypotheses and an explicit ambiguous result. |
| Native form ownership | KeePassXC, OneKeePass | Use actual ownership before visual/ancestor guesses. |
| Focus-anchored targeting | Browserpass, KeeWeb, Tusk, Padloc | Focus narrows candidates; it does not authorize credentials or establish role. |
| Pairwise field assignment | Kee | Match within a selected group with one-to-one constraints. |
| Incremental discovery | Bitwarden, PassFF, Psono | Per-root caches, bounded work, targeted invalidation, cancellation. |
| Shadow-root recovery | Passbolt, Bitwarden, AliasVault | Root registry, late-hydration checks, composed-path repair. |
| Host/slotted-label metadata | AliasVault | Transfer field semantics only when the internal field is unambiguous. |
| Segmented OTP | KeePassXC, Passbolt | Treat the component as one logical secret with several ordered slots. |
| Custom/site mappings | KeePassXC, Nextcloud Passwords | Declarative, scoped, uniquely resolved, test-backed, revocable. |
| Requery after focus | Browserpass | Revalidate the replacement and invalidate stale plans. |
| Context/lifecycle authorization | Bitwarden design; narrow checks in other clients | Browser-owned frame/document policy, not DOM claims. |
| Manual single-field fallback | Padloc, KeeWeb; stateless-manager workflows | Separate deliberate operation with prominent role/origin context. |

The evidence for each row is in the corresponding Section 3 entry. These techniques should become separately testable modules, not a monolithic function with hundreds of fallback branches.

## 4.2 Ten shortcuts not to inherit

| Shortcut | Why it is unsuitable as a new default | Replacement |
|---|---|---|
| First password input on the page | May belong to signup, OTP, a hidden clone, or another widget. | Group + role + flow + authorization. |
| Highest username and password scores independently | Can pair unrelated forms. | Constrained assignment inside one chosen group. |
| “Any password field means login” | A masked control can represent another secret. | Multi-role classification and uncertainty. |
| Two passwords always mean signup | Password changes, duplicate responsive controls, and mixed widgets break the rule. | Role evidence and ownership before counts. |
| `required` means account password | Confuses validation with purpose. | Track requiredness separately from semantic role. |
| `autocomplete=off` is an absolute veto | It is not a reliable password-manager permission signal. | Apply user/site policy separately. [MDN-autocomplete] |
| Same hostname suffix/prefix means trusted | Textual similarity is not exact origin identity. | Canonical URLs plus explicit credential scope. |
| Positive visibility score is sufficient | Strong metadata could otherwise outweigh an invisible target. | A separate current fill-eligibility gate. |
| Put the secret in `value` markup; truncate to `maxlength` | Adds exposure and silently changes credentials. | Native property operation; refuse/report incompatibility. |
| Inject the same secret into all frames | Discovery permission does not imply release permission. | Direct delivery only to the approved frame/document. |

# 5. Shared architecture and data contracts

**Everything in Sections 5–11 is a proposed specification for the new extensions.** The cited projects motivate the design; they do not establish that this exact architecture has been benchmarked or security-reviewed.

## 5.1 Module boundaries

```text
packages/
  contracts/             Versioned messages, role enums, plan/result schemas
  autocomplete/          Standards-aware token parser
  metadata/              Label/ARIA/identifier normalization
  classifier/            Pure field scores, flow hypotheses, abstention
  grouping/              Ownership and logical-cluster construction
  policy/                Credential origin and embedding authorization
  site-rules/            Declarative exceptions and user mappings
  test-corpus/           Synthetic pages, expected results, mutation scripts

extension/
  content/
    root-registry/       Document and accessible shadow roots
    discovery/           Incremental collection; no credential lookup
    geometry/            Current editability, visibility, hit testing
    targets/             Weak element handles and stale-target detection
    fill/                Small, reentrant-aware DOM interaction layer
    capture/             Selected-flow capture, never general keylogging
    inline-ui/           Hints and affordances; not the vault trust boundary
  background/
    frame-registry/      Browser-sourced tab/frame/document identities
    authorizer/          User selection, URL scope, unlock state, grant issuance
    vault-gateway/       Native or encrypted-store adapter
    operation-registry/  Expiring grants, cancellation, replay prevention
  ui/                    Browser-owned popup/options and approval surfaces
  adapters/chrome/       Chrome execution, lifecycle, permissions
  adapters/firefox/      Firefox execution, lifecycle, permissions
  manifests/             Generated browser-specific manifests
```

The classifier must not import browser APIs or vault code. The DOM collector must not be able to request arbitrary vault entries. The filler must consume a narrowly scoped approved operation, not a complete vault result set. The inline UI must not own long-lived credentials or unlock keys.

Use a vault abstraction so the detection core works with either a local encrypted vault or a native companion. A native bridge does not reduce the need for browser-side policy.

## 5.2 Keep four different identities

**Element identity:** an extension-owned opaque handle mapped to a live node with weak storage. Never use a CSS selector as the only identity of an already approved target.

**Logical group identity:** the current authentication widget, including its root/owner relationships and a generation number. Rebuilding a form can preserve a conceptual group while invalidating every element handle.

**Document identity:** browser-provided document identity where supported, plus a locally generated per-document nonce registered through an authenticated extension connection. A URL is not enough: two different documents can have the same URL.

**Operation identity:** a background-owned, expiring one-time grant for a particular user selection and target context. A page-supplied nonce or DOM attribute must never be a grant.

Keep a separate route/group revision for same-document navigation. A history change need not create a new browser document, but it can still invalidate the selected form or credential context.

## 5.3 Proposed TypeScript contracts

These are interface contracts for implementation, **not a complete executable extension**. The distinction between browser-derived context and untrusted content observations must survive serialization and runtime schema validation.

```ts
export type FieldRole =
  | "username" | "email-identifier"
  | "current-password" | "new-password" | "confirm-new-password"
  | "otp" | "otp-slot" | "pin" | "recovery-code"
  | "other" | "unknown";

export type AuthFlow =
  | "login" | "identifier-first" | "reauthentication"
  | "registration" | "password-change" | "password-reset"
  | "otp-challenge" | "recovery-challenge"
  | "non-authentication" | "ambiguous";

export type CredentialNeed =
  | "current-secret-requested" | "new-secret-requested"
  | "one-time-secret-requested" | "identifier-only"
  | "no-secret-control-observed" | "unknown";

export interface FieldObservation {
  readonly handle: string;
  readonly rootHandle: string;
  readonly nativeFormHandle: string | null;
  readonly groupHandle: string;
  readonly revision: number;
  readonly elementKind: "input" | "textarea" | "select" | "custom";
  readonly inputType: string | null;
  readonly autocomplete: {
    readonly valid: boolean;
    readonly section: string | null;
    readonly detail: string | null;
    readonly webauthn: boolean;
  };
  readonly featureIds: readonly string[];
  readonly roleScores: Readonly<Partial<Record<FieldRole, number>>>;
  readonly semanticRole: FieldRole | null;
  readonly editable: boolean;
  readonly visibleAtCollection: boolean;
  readonly emptyAtCollection: boolean;
  readonly requiredByMarkup: boolean;
}

export interface GroupAssessment {
  readonly groupHandle: string;
  readonly revision: number;
  readonly fields: readonly FieldObservation[];
  readonly hypotheses: readonly { flow: AuthFlow; score: number }[];
  readonly selectedFlow: AuthFlow;
  readonly need: CredentialNeed;
  readonly blockers: readonly string[];
}

export interface TrustedFrameBinding {
  readonly tabId: number;
  readonly frameId: number;
  readonly documentId: string | null; // Browser capability dependent.
  readonly registeredDocumentNonce: string;
  readonly navigationEpoch: number;
  readonly topOrigin: string;
  readonly frameOrigin: string;
  readonly privateContext: boolean;
}

export type FillOperation =
  | "login" | "identifier" | "generate-new-password"
  | "change-password" | "otp" | "manual-single-field";

export interface FillPlan {
  readonly groupHandle: string;
  readonly groupRevision: number;
  readonly operation: FillOperation;
  readonly assignments: readonly {
    handle: string;
    role: FieldRole;
    source: "username" | "saved-password" | "generated-password" | "otp";
  }[];
  readonly overwrite: "empty-only" | "explicitly-approved";
  readonly submit: false; // Submission is a separate approved operation.
}

export interface FillGrant {
  readonly opaqueGrantId: string;
  readonly binding: TrustedFrameBinding;
  readonly itemId: string;
  readonly planDigest: string;
  readonly expiresAt: number;
}

export type FillOutcome =
  | { status: "filled"; completedHandles: readonly string[] }
  | { status: "abstained"; reason: string }
  | { status: "cancelled"; reason: string }
  | { status: "partial"; completedHandles: readonly string[]; reason: string };
```

A plan digest prevents accidental plan substitution within the extension protocol; it does **not** make an attacker-controlled DOM truthful. Secret payloads travel separately from diagnostic observations and exist only for the authorized operation. The background registry—not a content-provided copy of `FillGrant`—is authoritative for grant validity.

`CredentialNeed` reports what the observed UI requests. It must not claim to prove a server will reject a passwordless submission or that no later step can request a password. That cannot be determined reliably from the current DOM alone.

## 5.4 Secret-free discovery

Discovery may evaluate whether a candidate is empty without returning its contents. Do not include password values, OTP values, entire form serialization, cookies, or vault entry contents in a classification request. Keep extracted labels and attributes local, bounded, and short-lived: even labels can contain private information.

Never send a page's DOM to a remote model to decide where credentials belong. Initial classification must work offline. Optional user-submitted bug reports should use sanitized, locally reviewed fixtures rather than automatic page uploads.

Do not keep value-bearing DOM expandos or page-visible metadata to remember detection state. Use extension-private weak maps. An element attribute such as `data-manager-approved` is attacker-controlled input, not internal state.

# 6. Discovery, grouping, and classification

## 6.1 Discovery is broader than permission to fill

Discover potentially relevant editable controls before deciding whether they are credentials. Include ordinary inputs and the controls needed for supported custom-field operations; recognize textareas/selects as generic controls without assuming they can receive passwords. Record read-only, disabled, hidden, and inert conditions separately.

Do not discard all hidden metadata. A hidden username can be useful context for a password-only step. However, context recognition does not authorize filling a hidden username or password. The initial system should fill secrets only into currently exposed, deliberately selected controls.

A revealed password may become a text input without changing its role. Preserve validated role history within the current document/group revision, but invalidate it when the control is replaced, reassigned, or meaningfully reclassified. Never preserve “password” identity indefinitely across unrelated SPA routes.

## 6.2 Standards-aware autocomplete parsing

HTML autocomplete is an ordered token grammar, not a bag of arbitrary words. Recognize section/group information and the field-detail token, including username, current-password, new-password, email, and one-time-code; treat the optional WebAuthn token according to its grammar position. A field can be a new-password field without being its confirmation partner. `off` does not reliably suppress password-manager behavior. [MDN-autocomplete] [WHATWG-forms]

**Implementation requirements:** return both parsed semantics and parse validity. Keep malformed but suggestive text as weak metadata, not valid semantics. An unsupported token does not justify assigning a secret. Track field-level detail independently from form-level autofill enablement.

Recommended semantic policy:

| Detail | Candidate meaning | Permitted default operation |
|---|---|---|
| `username` | Account identifier | Identifier or selected login. |
| `email` | Email-valued control | Identifier only when group context supports authentication. |
| `current-password` | Existing account secret | Selected login or old-password part of a change. |
| `new-password` | Proposed replacement/new account secret | Generation, reset, or new-password portion of an approved change. |
| `one-time-code` | One-time challenge response | OTP operation; never saved account password. |
| `webauthn` modifier | Passkey-related autocomplete context | Do not fabricate a password requirement. |
| Missing/invalid detail | Unknown | Continue classification or abstain. |

These mappings are a **conservative product policy**, not a guarantee that the website's markup is honest. Wrong markup should lead to a clearly scoped user override or abstention, not hidden automatic role reversal.

## 6.3 Label and identifier extraction

Create a structured feature record rather than concatenating the entire element markup. Extract native labels; explicit ARIA naming and referenced text; ID/name; placeholder/title; type/autocomplete; nearby short headings; and submit-affordance text. Preserve where each signal came from.

Normalize case, Unicode representation, whitespace, separators, and camelCase boundaries. Keep original text only in short-lived local debugging state. Match whole semantic tokens or deliberate phrase patterns before substrings. For example, a class containing “duration” should not become a negative authentication signal merely because some shorter token overlaps it.

Treat ARIA references within the appropriate tree scope. Do not resolve every `aria-labelledby` ID against the top document or assume IDs are globally unique across shadow roots. Bound the number of referenced nodes and the text extracted from each.

For a single-input custom component, host metadata may serve as field evidence. For a multi-input component, host metadata belongs to the group until individual roles can be resolved. Traverse assigned slots and composed ancestry without cycles. Do not impose an invented native form association across a shadow boundary.

Maintain localized token sets as reviewable data. Each new language pattern needs positive and negative fixtures. Do not translate field values or send labels to a translation service. Avoid using page language as an exclusive filter: multilingual and mixed-language forms exist.

## 6.4 Native forms first, logical groups second

An input's `form` property can identify a form that is not its ancestor, including an explicitly associated external control. Ancestor-only lookup therefore misses valid relationships. [MDN-input-form]

Build groups in this order:

1. Start from actual native ownership, including external associated controls.
2. Subdivide oversized or obviously multi-widget forms using semantic sections and selected interaction context; preserve native ownership as evidence.
3. For ownerless controls, locate the smallest meaningful container containing a coherent authentication set: dialog, role-form/group, component host, or bounded local ancestor.
4. Stop expansion before absorbing unrelated widgets, separate native forms, or the entire document without strong justification.
5. Select the user's interaction group, then assign roles inside it. Multiple plausible groups require user selection or abstention.

Use DOM order, composed ancestry, local headings, submit affordances, and relative geometry as corroboration. None should silently cross a native form boundary. Visual proximity alone is weak because responsive layouts can place unrelated widgets close together.

Represent segmented OTP as one logical field plus an ordered slot list. Represent an external submitter separately from field membership. Do not merge two groups merely because their submit buttons have the same label.

## 6.5 Flow classifier and decision table

| Flow | Strong evidence to seek | Appropriate fill behavior | Common confusion to reject |
|---|---|---|---|
| Login | Identifier plus current-password or coherent password request | Selected username and saved password | Newsletter email near an unrelated password field. |
| Identifier-first | Identifier plus continuation/login context; no current visible secret field | Username only; remember selected item narrowly | Search, invitation, checkout email, account creation. |
| Reauthentication | Current-password request in a selected account context | Saved password only | PIN/CVV or a new-password reset screen. |
| Registration | Account-creation context, new-password, confirmation/profile fields | New generated password and explicitly selected identity data | Current-password login. |
| Password change | Old/current plus new and optional confirmation roles | Existing secret only into old; generated secret only into new/confirmation | Same password copied into every masked field. |
| Password reset | Replacement-password context, usually no old password | New generated secret, not saved current secret | Reauthentication with a missing username. |
| OTP challenge | One-time-code or coherent verification group | Selected/current OTP; preserve leading zeroes | Account password, postal code, payment CVC. |
| Recovery challenge | Recovery-code wording and selected authentication context | Explicit selected recovery code | TOTP generation or normal password. |
| Non-authentication | Search/payment/token/settings context contradicts account authentication | No account-password fill | Generic masked field treated as login. |
| Ambiguous | Competing flows, inconsistent semantics, insufficient grouping | Explain and abstain; offer deliberate field mapping | Forced best guess. |

Do not make the number of password inputs the top-level classifier. Counts should be group-local features after removing hidden clones and separating OTPs. A one-password form can be signup; a two-password form can be a partial password change; a page can contain independent login and registration widgets.

Confirmation detection requires agreement among new-password semantics, confirmation wording, adjacency within the group, and operation context. Password values themselves are not needed for initial detection. At save/update time, an authorized capture path may compare new/confirmation values locally.

## 6.6 Explainable role scoring and constrained assignment

Use hard eligibility/operation constraints before soft scoring. Suggested uncalibrated development weights are: valid compatible semantic role +100; exact normalized role token in a native label +35; exact ID/name token +25; phrase/partial metadata +10; coherent group context +15; appropriate local sequence +5. Contradictory role evidence should reduce confidence or force ambiguity.

These numbers are **starting hypotheses, not measured probabilities or release thresholds**. Do not ship simply because a total exceeds an arbitrary number. Calibrate against held-out sites and synthetic counterexamples.

Keep a score vector per field rather than one generic “fillable” score. Enforce constraints such as one username per selected login group, no saved-password assignment to new/confirmation/OTP roles, and no field receiving two different secret sources. For a password change, allow one current-password assignment and one generated secret replicated only across verified new/confirmation roles.

Require both an adequate score and a margin over conflicting roles. Semantic contradiction can force abstention even when the score is high. User-defined exceptions should change an explicit rule in an exact scope; they should not turn off global safety constraints.

## 6.7 Dynamic discovery and cache invalidation

Use an initial bounded scan, then incremental observation. Maintain one root registry per frame/document. Observe child additions/removals and relevant attributes: type, name, ID, autocomplete, form association, disabled/read-only state, hidden/ARIA state, label references, role, and important class/style changes. Subscribe to label-text changes without repeatedly serializing large subtrees.

Schedule work in small batches and prioritize the focused/selected group. Separate cheap metadata invalidation from expensive layout measurement. A mutation in an unrelated feed should not trigger a full-document authentication scan.

Discovery triggers should include initial readiness, focus interaction, relevant mutations, newly discovered shadow roots, slot changes, route transitions, page restoration, and a user-requested retry. Add a bounded hydration revisit for components that attach roots without an observable light-DOM mutation.

Mutation observers do not make a cached target current. Before filling, resolve and recheck the live element synchronously wherever practical. Any await, focus action, event dispatch, navigation, or root replacement can invalidate earlier observations.

Implement cleanup as part of the same module: disconnect observers, remove listeners, cancel scheduled work, clear strong references, invalidate pending plans, and retire the registered document context. Do not leak observers when an extension reloads or a page enters/exits the back-forward cache.

## 6.8 Visibility and editability

Use a layered predicate: connected node; current owner document; supported mutable control; enabled and not read-only; not hidden/inert; usable geometry; current CSS/ancestor visibility; and interaction-relevant exposure. Recompute at fill time, not only discovery.

Hit testing should understand associated labels, the control's own wrapper/host, and extension-owned overlays identified by object identity. Check several points rather than only the center, but do not treat one successful point as a universal anti-clickjacking proof. Visual occlusion, transforms, clipping, transparent overlays, and page-controlled styling need adversarial tests.

A hidden control may be recognized as context yet ineligible for a secret. A control revealed by focus may be eligible after a fresh check. Do not remove disabled/read-only/hidden attributes simply to force a fill. On unsupported canvas/custom controls, explain the limitation rather than pretending a DOM write succeeded.

# 7. Credential authorization and safe filling

## 7.1 Threat model and unavoidable boundary

Assume the page can alter its DOM, attributes, labels, layout, event handlers, and navigation at inconvenient moments. Content-script isolation does not make page-controlled DOM trustworthy. Chrome's security guidance also warns that messages from content scripts need validation and that sensitive information sent to them may leak to the page. [Chrome-security]

The new extension must keep the vault and other-site credentials out of content scripts. Release only the selected information needed for an authorized fill. Once a password has been written into a site's control, that site's own scripts can generally access the value. This design reduces unintended disclosure; it **cannot make an authorized but compromised website unable to read its own filled password**. The user-facing security explanation must say so.

Do not claim that DOM heuristics detect phishing reliably, that HTTPS proves a site is legitimate, or that a closed shadow root is a trusted browser surface.

## 7.2 Origin and embedding policy

Use canonical URL parsing and an exact origin as the default credential-release scope: scheme, host, and effective port. Normalize through the platform URL parser rather than custom string splitting. Display unfamiliar/internationalized origins clearly in the approval UI. A public-suffix calculation can help organize related domains, but it is not a credential-sharing authorization policy. [PSL]

Store any broader URI match rule as explicit item configuration. Exact host, explicit host aliases, path-scoped applications, and registrable-domain matching are different modes. A permissive discovery match can offer a candidate in the popup without authorizing automatic filling.

Authorize the top-level document and recipient frame separately. A login iframe may legitimately have a different origin from the embedding page; support this through explicit user-approved scope or a carefully reviewed integration rule. Do not inherit permission merely because the frame is embedded under an otherwise trusted top-level site. Conversely, do not assert that all cross-origin iframe filling is impossible: permitted content scripts can execute in matching frames. [Chrome-content]

For opaque/sandboxed origins, `about:blank`, `srcdoc`, and related-origin injection, use browser-reported context and narrowly documented policy. Do not trust an iframe's HTML `src` string as proof of the live document's identity. When the browser adapter cannot establish the necessary identity, abstain rather than use URL-prefix inference.

Treat form action, submitter `formaction`, and redirects as additional risk/context signals. They do not fully describe where JavaScript may send a value. Never make “POST”, “same action path”, or “button says Sign in” the sole authorization condition.

## 7.3 Separate suggestion, selection, and release

Suggestions may reveal that matching entries exist, so even suggestions need privacy-conscious behavior. The browser-owned popup should show the recipient origin and selected operation. The default policy should require a deliberate user selection before releasing a saved password.

Inline controls may open the extension UI or request a suggestion. They must not be able to manufacture a valid credential-release grant through page-generated events. A trusted click alone is not enough when the surrounding page can arrange deceptive overlays. Keep exceptional trust decisions and cross-origin approvals in browser-owned UI.

Optional automatic page-load filling should be a later, separately reviewed feature, disabled by default. It needs stricter—not weaker—role, origin, visibility, and document-stability requirements. It must not fill registration, reset, change-password, recovery, or ambiguous flows automatically.

## 7.4 Proposed two-phase fill protocol

**Prepare:** the selected content context resolves the group, classifies fields, builds a value-free plan, and reports the plan plus its registered document identity. The background validates the message schema and browser sender metadata, checks the selected item and operation, resolves current top/frame context, and verifies unlock state and site policy.

**Authorize:** the background issues an expiring one-use grant bound to item ID, recipient frame/document, navigation epoch, group revision, operation, overwrite policy, and plan digest. The authoritative grant remains in the background operation registry. A supplied grant object is not trusted simply because its shape is valid.

**Commit:** target the approved frame/document directly. Immediately before release, recheck grant validity, frame context, and item permissions. In the recipient, resolve the exact handles, recheck current roles/ownership/editability/visibility, and cancel on mismatch. Only then perform the minimum value-setting operation.

**Observe outcome:** after every focus or dispatched event, revalidate remaining assignments. If the page replaces or reclassifies a target, stop or return a new value-free plan for approval according to the existing scope. Do not silently fall back to the next matching selector in another group. Report full, partial, cancelled, or abstained outcomes explicitly.

**Retire:** consume the grant and clear transient secret references. Invalidate grants on navigation, document disconnect, vault lock, item revocation, extension update, expiry, and relevant group changes. JavaScript cannot promise secure erasure of every string copy; minimize lifetime and replication rather than claiming guaranteed zeroization.

This is a two-phase application protocol, **not an atomic DOM transaction**. After the first secret is written, an event handler may already have read it. A later failure cannot undo that disclosure. Partial success must not trigger indefinite automatic retries.

## 7.5 Reentrant-aware DOM interaction

Use the native value setter appropriate to the element's owner realm and supported control type, not a generic attribute write. Follow it with the minimum tested event sequence required by the site/framework. Direct DOM assignment alone may not update all application state; upstream implementations show several compatibility strategies, but no one sequence should be declared universally correct. [Passky-content] [OneKeePass-fields]

Synthetic dispatched events are not made trusted by constructing more elaborate keyboard events. `isTrusted` has platform-defined semantics; extension code cannot turn its synthetic input into a real user keystroke by setting a property. [MDN-trusted]

Required fill-layer behavior:

- Preserve an existing user edit by default. Make overwrite an explicit part of the selected operation.
- Never silently truncate, normalize, trim, lowercase, or otherwise transform passwords. Treat a rejected/incompatible value as a failure.
- Avoid value attributes, hidden mirror fields, page-visible secret-bearing diagnostics, and broad `window.postMessage` credential transport.
- Recheck context after awaits and after focus/events; these are mutation opportunities, not inert steps.
- Verify observable acceptance without logging the value. Equality of the DOM value is necessary for some controls but does not prove the application accepted it or authentication succeeded.

A dedicated compatibility adapter may use a different sequence for a known widget. Such adapters must be narrowly scoped and regression-tested. Do not globally monkeypatch framework internals, intercept every keystroke, or run arbitrary downloaded JavaScript to improve autofill coverage.

## 7.6 Submission is a separate operation

Default to fill without submission. Filling a selected field is not consent to submit a form, accept terms, trigger account creation, or execute a payment.

When explicit submit support is added, use the intended submitter and preserve native validation semantics. `requestSubmit()` behaves like activating a submit button, including validation and submit-event dispatch; direct `submit()` bypasses important parts of that path. [MDN-request-submit]

Revalidate the selected submitter's ownership and operation context immediately before submission. Do not click a generic nearest button after failing to locate the real submitter. Keep “continue to password step” separate from “authenticate now”.

## 7.7 User mappings and site exceptions

Define site rules as bounded data: exact origin, optional approved frame origin, optional path matcher, shadow-host chain, field fingerprint, expected role, ownership/group constraints, and a unique-match requirement. Each rule needs a version, explanation, fixture, and expiry/review mechanism.

A rule may identify a field that generic heuristics miss. It may not expand credential origin scope, turn off document freshness, or authorize secrets for hidden/ineligible fields without a separate explicit product policy. Signed rule distribution authenticates the publisher; it does not make an unsafe rule safe.

The “choose this field” UI should show a non-secret preview of the mapping and require confirmation in extension UI. Bind temporary selection to the current document. For persistent mappings, store only the selector/fingerprint metadata needed to find the field—not page HTML or entered credentials.

Reject rules matching zero or multiple targets. Never use coordinates alone as a persistent password target. Allow users to inspect and delete every learned mapping, and include a one-click disable for a broken site rule.

# 8. Multi-step flows, capture, and updates

## 8.1 Identifier-first login

After the user selects an item and fills an identifier, retain a narrowly scoped continuation record: selected item ID, approved origins, tab/private context, document/route lineage, operation ID, and expiry. Do not keep the raw password in the page while waiting for the next step.

On the password step, rediscover and reauthorize. The continuation narrows the item choice; it does not override a changed origin, a different account, or a transition into registration. A newly shown account identifier should be compared locally where appropriate, without turning page-provided text into trusted authorization.

Cancel on unrelated navigation, another account selection, vault lock, timeout, or a flow contradiction. Reauthentication can legitimately omit the username control, so the absence of an editable username must not automatically prevent a selected password-only operation.

## 8.2 Signup, reset, and change-password operations

Keep generated passwords distinct from saved passwords in the plan and UI. For password changes, assign the existing secret only to the current-password field and the replacement only to verified new/confirmation fields. For reset flows without an old-password field, do not insert the old secret simply because one masked input exists.

Before filling a newly generated password, create an encrypted pending-generation record under the appropriate vault/session policy so an interrupted flow does not permanently lose the user's new credential. Do not commit it as the final account password until the user confirms or sufficient product-defined evidence supports a save/update prompt.

Generation policy may use field constraints as hints, but never silently change an existing saved password to fit a site's apparent constraints. Do not assume every new-password control has the same length/pattern rules as its neighbor; inconsistent constraints should produce a warning or abstention.

## 8.3 OTP and segmented controls

OTP recognition must be independent of masked/unmasked input type. Group one-character slots by shared container, ordering, labels/autocomplete, adjacency, and compatible constraints. Do not group every one-character input across the page.

Keep codes as strings to preserve leading zeroes. Fill a segmented component through its tested behavior: some widgets distribute a full pasted code from the first slot, while others require individual slot updates. Probe this only through safe fixtures or a reviewed adapter, not by repeatedly dumping a real code into multiple controls.

Revalidate after each event because auto-advance may replace or move slots. Refuse a slot count that cannot represent the selected code without truncation. Keep OTPs separate from recovery codes, static PINs, payment security codes, and postal codes.

A TOTP generator and passkey provider are separate subsystems. Detecting a challenge does not mean the extension possesses or should request the necessary secret. Do not add passkey API interception merely to improve ordinary password-field detection.

## 8.4 Credential capture without becoming a general recorder

Limit capture to an identified, selected authentication flow and an explicit save/update policy. Do not record values from every password-like input as the user types. Observe submission-related events and relevant flow transitions, keeping any pending data encrypted or ephemeral according to a documented lifecycle.

Capture should distinguish entered current password, generated replacement, confirmation, username, and OTP. OTPs and recovery responses must not become the saved account password. A failed login or validation error must not silently overwrite the previously working credential.

No single DOM event proves successful authentication. Combine product-defined signals conservatively and ask the user when uncertain. A disappearing form might indicate success, route change, cancellation, or a malicious page update.

Use an explicit pending-state machine:

```text
idle
 → selected-flow
 → candidate-captured or generated-password-pending
 → submission-observed
 → success-likely / failure-observed / outcome-unknown
 → save-or-update-confirmation
 → committed or discarded
```

Keep deduplication keys tied to operation and account identity, not just URL. Never overwrite a different selected account because two records share the same host. Expire abandoned pending records according to an explicit recoverability policy, and expose recoverable generated-password history only through authenticated vault UI.

# 9. Chrome and Firefox implementation requirements

## 9.1 One core, different background hosts

Current MDN documentation distinguishes Chrome MV3 background service workers from Firefox background scripts/event pages; Firefox does not use `background.service_worker` in the same way. Generate and test browser-specific manifests instead of assuming one background declaration behaves identically everywhere. [MDN-background]

Keep long-lived logical state reconstructible from non-secret metadata, encrypted persistence, or a native vault. Chrome can terminate an idle extension service worker, and its global variables are not durable storage. Register event listeners at initialization and handle fresh starts intentionally. Do not keep a security-critical grant valid merely because an in-memory boolean once said the vault was unlocked. [Chrome-worker]

Treat restart conservatively: outstanding fill grants should expire or require reauthorization. A retry after restart must not replay a consumed fill or resubmit a form.

## 9.2 Per-frame execution and permissions

Use a content script per permitted frame instead of making the top frame responsible for traversing every child document. Each context maintains its own roots and observations; the background decides which context may receive data. Chrome's scripting API provides explicit execution targets, including frame/document targeting where supported. [Chrome-scripting]

Use an adapter capability table rather than assumed parity for document IDs, related-origin frame matching, shadow-root access, lifecycle events, and message serialization. The same pure classifier can run everywhere; the surrounding identity/permission checks may differ.

Minimize host permissions and clearly separate always-on detection from user-triggered active-tab operation. `activeTab` is not a universal grant to all unrelated embedded origins. Denied/revoked permissions should produce a useful explanation, not trigger a less secure DOM workaround. Browser-internal pages and restricted stores are expected unsupported contexts. [Chrome-content] [MDN-content]

Do not send secrets through an all-frame broadcast and rely on each recipient to decide whether to ignore them. Make the background choose the recipient before serializing the secret payload.

## 9.3 Shadow roots: capability detection, not blanket impossibility

Ordinary `element.shadowRoot` exposes an open root. Extension-specific capabilities can expose closed roots: Chrome documents `chrome.dom.openOrClosedShadowRoot`, while Firefox's equivalent is the element property `openOrClosedShadowRoot`. Wrap the appropriate mechanism, feature-detect it, and test actual supported browser versions. [Chrome-dom] [MDN-shadow]

Restrict probing to plausible hosts; handle exceptions without logging sensitive node contents. Do not assume that every host, user-agent internal control, or cross-realm object is safe to probe identically. Include Firefox ESR in compatibility tests because the Passbolt release history demonstrates a real regression from expanding this surface. [PB-firefox-versions]

Maintain a root registry with strong ownership only while the document is active and weak element links where possible. Cross-root traversal must carry the recipient document and group identity, not flatten every root into an unscoped global selector list.

Closed roots used for extension UI are an encapsulation aid, not the place to keep vault secrets or to make high-risk trust decisions.

## 9.4 Framework and realm boundaries

Avoid top-window `instanceof` assumptions for controls belonging to another document. Prefer the local per-frame collector and owner-realm constructors/property descriptors. Browser wrappers and isolated worlds can differ; test rather than relying on a generic “works with React” claim.

Do not use a page-world bridge by default. If a documented compatibility adapter genuinely needs one, it must expose a small fixed operation, not arbitrary code execution or a generic credential bus. Never expose vault APIs through a window message listener.

Use a small owned inline UI with explicit lifecycle cleanup. It should survive ordinary CSS without mutating large portions of the host page. Rendering origin/label strings must use safe text operations, not trusted HTML interpretation. Keep web-accessible extension resources to those necessary for operation. [Chrome-security]

## 9.5 Native-manager integration

Native messaging is a browser-mediated connection to a separately installed native application with its own host manifest and extension allowlisting. It is not equivalent to an unauthenticated localhost HTTP endpoint. Chrome and Firefox host-manifest details differ and should live in their respective adapters. [MDN-native]

The proposed native protocol must authenticate the permitted extension installation, support explicit association/unlock, and accept only structured operations. Validate sizes, types, item IDs, origins, and request IDs. The content script must never supply an arbitrary executable path, shell command, or native-host name.

Keep credential lookup and policy coherent across the browser and native application. A native manager should receive the actual browser-authorized origin/context, not blindly trust a page-provided URL. Native approval must not be bypassed by a browser-side cached result after the vault locks.

## 9.6 Packaging, updates, and browser parity

Create separate release artifacts and automated manifest validation. Pin build dependencies, produce source maps for controlled debugging rather than exposing secrets in error reports, and retain the source/build correspondence for each release. Package heuristics/model data locally by default.

Require identical pure-classifier outputs for the same normalized fixture input. Permit adapter-specific outcomes only when documented capabilities genuinely differ; record such differences in tests rather than silently skipping Firefox cases.

Treat private browsing, multiple profiles, containers where applicable, and permission changes as separate contexts. Never let a selected item or continuation from one private/profile context authorize another.

# 10. Regression and adversarial test specification

## 10.1 Test organization

Every fixture should define the DOM and styles; expected field roles; expected logical groups; flow hypotheses; permitted and forbidden assignments; interaction/mutation sequence; frame origins; and expected final outcome. Use synthetic credentials that cannot authenticate anywhere.

Test collection/classification with a fast pure/unit layer. Test layout, frames, shadow roots, focus, browser messaging, and native integration in actual browsers. A DOM emulator cannot validate all those boundaries.

Playwright documents extension testing in a persistent Chromium context. Use a supported Chromium extension harness rather than assuming an arbitrary branded-browser launch flag will work. For Firefox, use the real WebExtension build through `web-ext` and an appropriate browser automation harness; merely running Playwright's Firefox engine does not establish that the Firefox extension was installed and exercised. [Playwright-extension] [Firefox-web-ext]

## 10.2 Required fixture matrix

| ID | Scenario | Required outcome |
|---|---|---|
| F01 | Ordinary labeled username/current-password form | One login group, correct two-field assignment. |
| F02 | Correct autocomplete, meaningless IDs/names | Semantic roles remain sufficient candidates. |
| F03 | Missing autocomplete, meaningful native labels | Correct local role inference. |
| F04 | Labels resolved through `for` | Correct association; unrelated labels ignored. |
| F05 | Inputs nested inside labels | Correct association without duplicate fields. |
| F06 | ARIA-label and multiple labelled-by references | Bounded local text extraction and correct role evidence. |
| F07 | Duplicate IDs in different roots | No cross-root label or target confusion. |
| F08 | Missing type attribute on username | Text-like candidate recognized. |
| F09 | Password revealed as text in place | Role preserved only within valid group/context. |
| F10 | Masked OTP field | Never receives the saved account password. |
| F11 | Required search/contact/payment field | `required` does not create authentication classification. |
| F12 | `autocomplete=off` login | User policy and role evidence remain separate. |
| F13 | Malformed/unknown autocomplete sequence | Weak hint or abstention, not invented valid semantics. |
| F14 | Sectioned autocomplete and WebAuthn modifier | Correct parse; no fabricated password requirement. |
| F15 | Localized and mixed-language labels | Correct supported vocabulary without remote lookup. |
| F16 | CSS utility classes with misleading substrings | No false role/negative classification. |
| G01 | Formless modal login | Small coherent logical group. |
| G02 | Two independent login widgets | User-selected group only. |
| G03 | Login and signup displayed together | Current secret never filled into signup. |
| G04 | Newsletter field before login widget | Newsletter not chosen as login identifier. |
| G05 | Username/control outside form with `form=id` | Native owner recognized. |
| G06 | Submitter outside form | Association preserved; no automatic click. |
| G07 | One giant form containing several account panels | Logical subgroup selection, not whole-form indiscriminate fill. |
| G08 | Checkbox/search/OTP between username and password | No unconditional adjacency assumption. |
| G09 | Password-only reauthentication | Selected saved-password-only plan. |
| G10 | Several plausible usernames | Ambiguous result or explicit choice. |
| G11 | Four or more password-like controls | Classified/abstained intentionally; no silent generic count rule. |
| G12 | Owner/ancestor changes after discovery | Old group revision invalidated. |
| S01 | One-password registration | Generation path, not saved-password login. |
| S02 | New password plus confirmation | Same generated secret only in verified new roles. |
| S03 | Current/new/confirm password change | Two secret sources assigned correctly. |
| S04 | Reset without current password | Existing secret never injected. |
| S05 | Identifier-first same-document transition | Selection continuation narrowed, group rediscovered. |
| S06 | Identifier-first full navigation | New document explicitly reauthorized. |
| S07 | Account identity changes between steps | Continuation cancelled or reconfirmed. |
| S08 | Failed login followed by retry | No accidental vault overwrite or unlimited auto-retry. |
| S09 | Single OTP with a leading zero | Exact string preserved. |
| S10 | Segmented OTP lengths 4, 6, and 8 | One logical component, correct order, no truncation. |
| S11 | Two OTP components on the page | Selected component only. |
| S12 | Recovery code versus OTP versus PIN/CVC | Distinct roles and operation restrictions. |
| D01 | Open shadow root | Candidate and labels discovered within correct scope. |
| D02 | Closed shadow root with supported extension capability | Bounded discovery; no ordinary-page capability assumption. |
| D03 | Unsupported/throwing root probe | Safe abstention/skip without crash. |
| D04 | Shadow root attached after initial scan | Revisit/focus repair discovers it. |
| D05 | Nested roots and assigned slots | Composed ancestry without cycles/duplication. |
| D06 | Single-input host carries label/name | Controlled metadata transfer. |
| D07 | Multi-input host carries one generic label | No blanket role transfer. |
| D08 | Light-DOM node moved between roots/groups | Old handles and relationships invalidated. |
| D09 | Attribute-only change to type/autocomplete | Relevant classification invalidated. |
| D10 | Label text changes without new inputs | Relevant role evidence refreshed. |
| D11 | Form replaces target on focus | Replacement revalidated; unrelated fallback forbidden. |
| D12 | Input event replaces the next target | Partial/cancelled result, not stale second fill. |
| D13 | Continuous unrelated mutation storm | Bounded CPU work, interaction remains responsive. |
| D14 | Back-forward cache restore | Appropriate reconstruction, no stale grant replay. |
| D15 | Extension reload/disconnect | Cleanup, no duplicate observers/UI/listeners. |
| D16 | Flutter/canvas/custom editing control | Explicit unsupported or tested adapter outcome, not false success. |
| V01 | Hidden, transparent, clipped, or offscreen password | No default secret fill. |
| V02 | Read-only/disabled/inert control | No forced mutation to make it fillable. |
| V03 | Legitimate floating label covers center | Label-aware exposure handling. |
| V04 | Foreign overlay covers control | Block or require safe explicit resolution; no blanket ignore. |
| V05 | Page forges extension-like tag/ID | Not treated as owned UI. |
| V06 | Field becomes hidden after plan approval | Commit rejected. |
| V07 | Password longer than maxlength | No silent truncation. |
| V08 | Existing user value or edit after preparation | Preserved unless overwrite explicitly authorized. |
| A01 | Exact approved top-level origin | Authorized selected operation only. |
| A02 | Similar prefix/suffix host | No scope match from textual similarity. |
| A03 | Different port or HTTP downgrade | Fresh policy decision; no implicit exact-origin match. |
| A04 | Trusted top page with unapproved cross-origin frame | No secret release to frame. |
| A05 | Explicitly approved identity-provider frame | Direct recipient targeting with embedding policy. |
| A06 | Sandboxed opaque frame/about:blank/srcdoc | Capability-aware explicit policy or abstention. |
| A07 | Frame navigates after suggestions appear | Grant invalidated before delivery. |
| A08 | Same URL loaded as a new document | Old document grant rejected. |
| A09 | Content message forges tab/frame/origin fields | Browser sender/context wins; request rejected. |
| A10 | Expired/replayed/consumed grant | No fill. |
| A11 | Background restart while popup is open | Reauthorization, not stale replay. |
| A12 | Vault locks or entry access is revoked mid-operation | No additional secret release. |
| A13 | All-frame discovery with several origins | Only approved recipient receives secret payload. |
| A14 | Form action or submitter changes after approval | Reassess; no automatic submission. |
| A15 | Private-context versus normal-context continuation | Strict separation. |
| A16 | Page fabricates UI clicks or message events | Cannot mint a grant or query the vault. |
| P01 | User generates then abandons password change | Recoverable pending record, not incorrect committed update. |
| P02 | Confirmation differs from new password | No silent save/update. |
| P03 | OTP submitted after password | OTP not stored as account password. |
| P04 | Multiple accounts on same origin | Selected account updated, never host-only overwrite. |
| P05 | User declines save | Pending capture discarded according to policy. |
| P06 | Native host unavailable or rejects association | Clear failure, no insecure localhost fallback. |
| P07 | Invalid/oversized native or extension message | Rejected before sensitive operation. |
| P08 | Declarative rule matches two targets | Rule refuses rather than choosing first. |

The matrix contains **88 named scenario rows**. Variants within a row must be enumerated in the executable fixture manifest, and a listed scenario is not a claim that its test has already been run.

## 10.3 Mutation and metamorphic tests

Add transformations to each baseline page: randomize IDs/classes, translate labels using supported dictionaries, insert decoy forms, add hidden clones, change order within valid ownership, wrap fields in components, move controls using `form=id`, and swap nodes during focus/input events.

Specify what must remain invariant. Renaming a meaningless class must not change role classification; changing a valid current-password role to new-password must change the permissible operation; adding an unrelated form must not redirect a selected fill; navigating a recipient frame must invalidate release.

Test temporal sequences, not just static screenshots. The interesting failure may occur after the first assignment, when a page's handler modifies the second target. Record partial outcomes and verify no unapproved subsequent writes occur.

## 10.4 Metrics and release bars

Measure field-role precision/recall, group-assignment accuracy, flow classification, selective accuracy at each abstention rate, and end-to-end successful fill without wrong-field writes. Report automatic and explicit-manual modes separately. “Found a password input” is not a useful success metric by itself.

Security-regression cases require zero unauthorized-origin releases and zero forbidden-role assignments in the controlled suite. Passing that suite is a release gate, not a mathematical proof of security.

Track performance on declared hardware/browser versions: scan work, long tasks, discovery latency after mutation, interaction-to-ready latency, memory retention after navigation, and worker restart recovery. Initial budgets might target a 5–10 ms incremental work slice and bounded focused-group discovery, but these are proposed budgets requiring measurement—not benchmark results from this research.

Default diagnostics should contain reason codes, aggregate counters, engine version, and timing buckets, not raw URLs, labels, page HTML, credential lengths, usernames, passwords, or OTPs. Even hashes of site identifiers can expose browsing patterns; do not assume hashing automatically anonymizes telemetry.

# 11. Build sequence and acceptance gates

## 11.1 Work packages

| Phase | Builder deliverable | Acceptance gate |
|---|---|---|
| 0. Evidence lock | Selected upstream commit IDs, file/license ledger, independent design decisions | Every borrowed artifact has known provenance and applicable license. |
| 1. Contracts and corpus | Runtime message schemas, pure role/flow types, initial fixture harness | Schema-negative tests and baseline role fixtures pass in CI. |
| 2. Conservative discovery | Native form ownership, labels/ARIA, autocomplete, local grouping | Ordinary login, identifier-only, reauthentication, and decoy cases pass. |
| 3. Explicit manual fill | Browser-owned selection, background grants, direct frame delivery | Origin/document/overwrite/expiry tests pass before real-secret testing. |
| 4. Dynamic components | Root registry, observer invalidation, focus repair, controlled setter adapter | Replacement, shadow/slot, framework, and cleanup fixtures pass in both browsers. |
| 5. Complex auth | Registration, reset/change, OTP, continuation, pending capture | No current/new/OTP cross-assignment; safe update state machine verified. |
| 6. Overrides and breadth | Declarative site rules, user mappings, localized tokens | Every rule has fixtures and cannot bypass authorization. |
| 7. Optional automation | Explicit per-site automatic fill, calibrated confidence, narrow retry | Independent security review and stricter automatic-mode acceptance suite. |
| 8. Release hardening | Reproducible packages, native adapter tests, privacy audit, restart tests | Browser parity report, known limitations, rollback mechanism. |

A new site compatibility rule is not complete until its negative case also passes. A new selector that increases recall while introducing a wrong-field secret assignment must not ship.

## 11.2 Builder instructions suitable for a task contract

Implement the core without dependence on a particular vault provider. Keep role detection, group classification, policy authorization, and DOM filling separately testable. Implement abstention as a first-class result, not an exception hidden from the user.

Start with explicit user-triggered fill. Do not implement automatic submission in the initial release. Do not deliver vault lists, other-origin secrets, or unlock keys to content scripts. Do not use remote inference, remote executable site rules, or a generic page-to-vault messaging bridge.

Before any real-secret testing, pass the origin/frame/document and role-separation fixtures. Before claiming Chrome/Firefox parity, run the actual packaged extensions in both browsers, including Firefox ESR where supported. Before importing upstream source, resolve its exact license and pin its revision.

The completed implementation must provide a non-secret explanation for each abstention: ambiguous role, ambiguous group, unsupported control, missing permission, unauthorized frame, stale document, changed target, nonempty field, expired grant, or vault unavailable. Do not collapse these into “autofill failed.”

## 11.3 Definition of done

The builder should deliver two installable development packages, one shared classifier test suite, real-browser integration results, a fixture manifest with expected outcomes, a threat model, a permissions rationale, a source/license ledger, and a documented limitations page.

No feature is considered complete merely because it works on one familiar login site. No security check is considered complete merely because it exists in both adapters. The integration tests must demonstrate that it still operates after navigation, focus-triggered replacement, background restart, and user cancellation.

# 12. Licensing, reproducibility, and remaining uncertainty

## 12.1 Reuse policy

The easiest engineering path is not necessarily to copy the largest codebase. Use this report as a behavior specification and implement a coherent design. Where a small upstream module is genuinely useful, record exactly which file and revision is being reused and preserve the required notices.

Repository names do not determine licensing. Bitwarden's root license explicitly distinguishes its default GPLv3 code from a separately licensed subtree. Kee's root license is AGPLv3, while PassFF's inspected root license is GPLv2. Buttercup's extension and Tusk are MIT; Psono's client declares Apache-2.0. These differences matter when choosing a dependency or copying a helper. [BW-license] [Kee-license] [PassFF-license] [Buttercup-license] [Tusk-license] [Psono-license]

Do not treat “open source” as “no obligations.” Review applicable source-distribution, notice, modification, and dependency requirements against the actual files and distribution model. The report is not legal clearance or a license-compatibility opinion. An independent reimplementation should still avoid copying protected code, substantial tables, trained parameters, or test assets without assessing their terms.

Keep a reuse record with: upstream repository; full commit; file path; license/header; whether code, constants, model data, or tests were incorporated; modifications; notices; and resulting distribution obligations. Unknown-license entries in the inventory must not become dependencies until resolved.

## 12.2 Reproducibility procedure

This research read public source views; it did **not** create a commit-pinned local mirror of every project. The builder should create a reproducible evidence lock before implementation. Example commands below are instructions, not a claim they were executed during this review:

```sh
# Run inside each independently obtained, trusted upstream checkout.
git rev-parse HEAD
git status --short
git log -1 --format='%H %cI %s'
git ls-files '*LICENSE*' '*COPYING*' '*NOTICE*'
git grep -n -E 'autocomplete|one-time-code|new-password|current-password' -- .
git grep -n -E 'MutationObserver|shadowRoot|openOrClosedShadowRoot|composedPath' -- .
git grep -n -E 'querySelector|form\.elements|activeElement|elementFromPoint' -- .
git grep -n -E 'executeScript|sendMessage|nativeMessaging|requestSubmit' -- .
```

Record the exact build/dependency lock separately from the source commit. A monorepo's newest branch, a dependency's latest source, and an extension's store version may be different artifacts. For a reused detector dependency, follow the locked version, not only the importing repository's name.

Store sanitized fixture HTML/CSS/scripts and expected outcomes alongside the detection-engine version. Keep upstream behavior tests separate from the new product's acceptance tests: reproducing an upstream shortcut is not the same as meeting the new security policy.

## 12.3 Known research gaps

The census is not exhaustive across every obscure or deleted extension. Fourteen inventory entries have no direct core detector/filler analysis. Passit and Passopolis need exact license/build follow-through; Mitro's original source could not be retrieved sufficiently; PassWall/Passwork remain unresolved candidates. Those gaps are not filled with inferred behavior.

Several inspected projects use additional services, settings, validators, site rules, or browser-specific paths beyond the files read. Therefore, a local code observation must not be converted into a blanket claim about product security or feature absence. No ranking of “most accurate” or “most secure” can be justified from this review.

Moving-branch source views can be cached inconsistently. The Passbolt investigation exposed this directly: newer shadow services were available while a manager-file response reflected older content. Current release notes and individually inspected files are cited separately; no assertion is made that the fetched views together represent one immutable build.

The report supplies a broad evidence base and a concrete implementation/test design. It does not supply empirical success rates, a finished extension, cryptographic-vault implementation, passkey-provider design, or a guarantee of compatibility with every website.

# 13. Source register

All sources below were consulted for this September 5, 2026 research pass. Repository roots establish identity, declared browser targets, licensing, and project status; **direct file links are the evidence for implementation details**. Most use moving branches. Archive/release dates refer to the cited project records, not an inferred maintenance assessment.

## 13.1 Highest-value code reading order

| Priority | Source files | Reading purpose |
|---|---|---|
| 1 | [Bitwarden autofill design][BW-design] and [lifecycle design][BW-lifecycle] | Separate observation, authorization, retries, and document lifecycle. |
| 2 | [KeePassXC field module][KXC-fields] | Pairing, username-only, OTP, visibility, and custom mapping behavior. |
| 3 | [Proton Fathom module][Proton-fathom] | Separate field/form features and conflicting classifications. |
| 4 | [AliasVault detector][Alias-detector] and [patterns][Alias-patterns] | Modern-component metadata and structured heuristics. |
| 5 | [Passbolt selectors][PB-selector], [root resolver][PB-shadow-resolver], [query service][PB-shadow-query], [focus healer][PB-focus] | Bounded shadow traversal and late-root repair. |
| 6 | [Kee field assignment][Kee-fill] | Stored-entry/page-field matching and overwrite handling. |
| 7 | [Browserpass injection][Browserpass-inject] | Focus mutation/replacement and fallback tradeoffs. |
| 8 | [PassFF page module][PassFF-page] | Configurable role competition. |
| 9 | [Passky content][Passky-content], [Passman legacy manager][Passman-legacy], [Tusk injection][Tusk-inject] | Small implementations that make grouping/role pitfalls visible. |
| 10 | [Psono observer base][Psono-base], [Buttercup integration][Buttercup-detection], [Locust inputs][Locust-inputs] | Scheduling alternatives and reusable target abstractions. |

## 13.2 Citation scope

Bracketed references throughout this report resolve to the original repository, implementation file, license, release record, or platform documentation. The raw Markdown retains the complete link definitions below. PassFF source links use its public GitHub mirror; the project identifies Codeberg as its canonical development location. No source link is intended to imply that an entire repository was audited.

[Alias-detector]: https://raw.githubusercontent.com/aliasvault/aliasvault/main/apps/browser-extension/src/utils/formDetector/FormDetector.ts
[Alias-patterns]: https://raw.githubusercontent.com/aliasvault/aliasvault/main/apps/browser-extension/src/utils/formDetector/FieldPatterns.ts
[Alias-repo]: https://github.com/aliasvault/aliasvault
[BW-autofiller]: https://raw.githubusercontent.com/bitwarden/clients/main/apps/browser/src/autofill/content/autofiller.ts
[BW-collect]: https://raw.githubusercontent.com/bitwarden/clients/main/apps/browser/src/autofill/services/collect-autofill-content.service.ts
[BW-design]: https://raw.githubusercontent.com/bitwarden/clients/main/apps/browser/src/autofill/autofill.design.md
[BW-license]: https://raw.githubusercontent.com/bitwarden/clients/main/LICENSE.txt
[BW-lifecycle]: https://raw.githubusercontent.com/bitwarden/clients/main/apps/browser/src/autofill/lifecycle.design.md
[BW-repo]: https://github.com/bitwarden/clients
[Browserpass-inject]: https://raw.githubusercontent.com/browserpass/browserpass-extension/master/src/inject.js
[Browserpass-repo]: https://github.com/browserpass/browserpass-extension
[Buttercup-detection]: https://raw.githubusercontent.com/buttercup/buttercup-browser-extension/master/source/tab/services/formDetection.ts
[Buttercup-license]: https://raw.githubusercontent.com/buttercup/buttercup-browser-extension/master/LICENSE
[Buttercup-repo]: https://github.com/buttercup/buttercup-browser-extension
[Chrome-content]: https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts
[Chrome-dom]: https://developer.chrome.com/docs/extensions/reference/api/dom
[Chrome-scripting]: https://developer.chrome.com/docs/extensions/reference/api/scripting
[Chrome-security]: https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure
[Chrome-worker]: https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
[Dashlane-public]: https://www.dashlane.com/blog/dashlanes-web-extension-code-now-publicly-available
[Firefox-web-ext]: https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/
[Gopass-content]: https://raw.githubusercontent.com/gopasspw/gopassbridge/master/web-extension/content.js
[Gopass-repo]: https://github.com/gopasspw/gopassbridge
[HTTPConnector-repo]: https://github.com/smorks/keepasshttp-connector
[Helper-repo]: https://github.com/belaviyo/keepass-macpass-helper
[KXC-fields]: https://raw.githubusercontent.com/keepassxreboot/keepassxc-browser/develop/keepassxc-browser/content/fields.js
[KXC-form]: https://raw.githubusercontent.com/keepassxreboot/keepassxc-browser/develop/keepassxc-browser/content/form.js
[KXC-license]: https://raw.githubusercontent.com/keepassxreboot/keepassxc-browser/develop/LICENSE
[KXC-repo]: https://github.com/keepassxreboot/keepassxc-browser
[Kee-fill]: https://raw.githubusercontent.com/kee-org/browser-addon/master/src/page/formFilling.ts
[Kee-forms]: https://raw.githubusercontent.com/kee-org/browser-addon/master/src/page/formsUtils.ts
[Kee-license]: https://raw.githubusercontent.com/kee-org/browser-addon/master/LICENSE
[Kee-repo]: https://github.com/kee-org/browser-addon
[KeeWeb-content]: https://raw.githubusercontent.com/keeweb/keeweb-connect/master/src/content/content-page.ts
[KeeWeb-repo]: https://github.com/keeweb/keeweb-connect
[LessPass-license]: https://raw.githubusercontent.com/lesspass/lesspass/main/LICENSE
[LessPass-repo]: https://github.com/lesspass/lesspass
[Lockwise-license]: https://raw.githubusercontent.com/mozilla-lockwise/lockwise-addon/master/LICENSE
[Lockwise-repo]: https://github.com/mozilla-lockwise/lockwise-addon
[Locust-inputs]: https://raw.githubusercontent.com/buttercup/locust/master/source/inputs.ts
[Locust-repo]: https://github.com/buttercup/locust
[MDN-autocomplete]: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete
[MDN-background]: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background
[MDN-content]: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_scripts
[MDN-input-form]: https://developer.mozilla.org/en-US/docs/Web/API/HTMLInputElement/form
[MDN-native]: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging
[MDN-request-submit]: https://developer.mozilla.org/en-US/docs/Web/API/HTMLFormElement/requestSubmit
[MDN-shadow]: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/dom/openOrClosedShadowRoot
[MDN-trusted]: https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted
[MasterPassword-repo]: https://github.com/ttyridal/masterpassword-firefox
[Mitro-mirror]: https://github.com/mkemal/mitro
[NCPasswords-adapters]: https://github.com/marius-wieschollek/passwords-webextension/tree/master/src/js/Client/PasswordPaste
[NCPasswords-forms]: https://raw.githubusercontent.com/marius-wieschollek/passwords-webextension/master/src/js/Services/FormService.js
[NCPasswords-paste]: https://raw.githubusercontent.com/marius-wieschollek/passwords-webextension/master/src/js/Client/PasswordPaste/GenericPasswordPaste.js
[NCPasswords-repo]: https://github.com/marius-wieschollek/passwords-webextension
[OneKeePass-alpha]: https://github.com/OneKeePass/desktop
[OneKeePass-fields]: https://raw.githubusercontent.com/OneKeePass/onekeepass-browser/main/src/main/onekeepass/browser/content/form_fields.cljs
[OneKeePass-repo]: https://github.com/OneKeePass/onekeepass-browser
[PB-cta]: https://raw.githubusercontent.com/passbolt/passbolt_styleguide/master/src/react-web-integration/lib/InForm/InFormCallToActionField.js
[PB-faq]: https://github.com/passbolt/passbolt-docs/blob/main/docs/user/faq/why-my-autofill-doesnt-work.mdx
[PB-firefox-versions]: https://addons.mozilla.org/en-US/firefox/addon/passbolt/versions/
[PB-focus]: https://raw.githubusercontent.com/passbolt/passbolt_styleguide/master/src/react-web-integration/services/ShadowDom/ShadowDomFocusHealerService.js
[PB-releases]: https://github.com/passbolt/passbolt_browser_extension/releases
[PB-selector]: https://raw.githubusercontent.com/passbolt/passbolt_styleguide/master/src/react-web-integration/lib/InForm/InFormFieldSelector.js
[PB-shadow-query]: https://raw.githubusercontent.com/passbolt/passbolt_styleguide/master/src/react-web-integration/services/ShadowDom/ShadowDomQueryService.js
[PB-shadow-resolver]: https://raw.githubusercontent.com/passbolt/passbolt_styleguide/master/src/react-web-integration/services/ShadowDom/ShadowRootResolverService.js
[PM-emersion]: https://github.com/emersion/passwordmaker
[PM-mpcomplete]: https://github.com/mpcomplete/passwordmaker
[PMPro-manifest]: https://raw.githubusercontent.com/passwordmaker/chrome-passwordmaker/master/manifest.json
[PMPro-popup]: https://raw.githubusercontent.com/passwordmaker/chrome-passwordmaker/master/javascript/popup.js
[PMPro-repo]: https://github.com/passwordmaker/chrome-passwordmaker
[PSL]: https://publicsuffix.org/learn/
[Padloc-content]: https://raw.githubusercontent.com/padloc/padloc/main/packages/extension/src/content.ts
[Padloc-license]: https://raw.githubusercontent.com/padloc/padloc/main/LICENSE
[Padloc-repo]: https://github.com/padloc/padloc
[PassFF-license]: https://raw.githubusercontent.com/passff/passff/master/LICENSE
[PassFF-page]: https://raw.githubusercontent.com/passff/passff/master/src/modules/page.js
[PassFF-repo]: https://github.com/passff/passff
[PassIFox-repo]: https://github.com/pfn/passifox
[Passbolt-repo]: https://github.com/passbolt/passbolt_browser_extension
[Passit-autofill]: https://passit.io/blog/release-1-11/
[Passit-firefox]: https://passit.io/blog/release-1-6/
[Passit-repo]: https://gitlab.com/passit/passit-frontend
[Passky-content]: https://raw.githubusercontent.com/Rabbit-Company/Passky-Browser-Extension/main/js/content-script.js
[Passky-manifest]: https://raw.githubusercontent.com/Rabbit-Company/Passky-Browser-Extension/main/manifest.json
[Passky-repo]: https://github.com/Rabbit-Company/Passky-Browser-Extension
[Passman-entry]: https://raw.githubusercontent.com/nextcloud/passman-webextension/master/src/entrypoints/content/index.ts
[Passman-legacy]: https://raw.githubusercontent.com/nextcloud/passman-webextension/master/src/services/frontend/LegacyFormManagerService.ts
[Passman-remote]: https://raw.githubusercontent.com/nextcloud/passman-webextension/master/src/entrypoints/content/remoteCallableFunctions.ts
[Passman-repo]: https://github.com/nextcloud/passman-webextension
[Passopolis-repo]: https://github.com/WeAreWizards/passopolis-extensions
[Pear-content]: https://raw.githubusercontent.com/tetherto/pearpass-app-browser-extension/main/src/content/index.js
[Pear-download]: https://pass.pears.com/download/
[Pear-findforms]: https://raw.githubusercontent.com/tetherto/pearpass-app-browser-extension/main/src/content/utils/findLoginForms.js
[Pear-getfield]: https://raw.githubusercontent.com/tetherto/pearpass-app-browser-extension/main/src/content/utils/getField.js
[Pear-license]: https://raw.githubusercontent.com/tetherto/pearpass-app-browser-extension/main/LICENSE.md
[Pear-repo]: https://github.com/tetherto/pearpass-app-browser-extension
[Pear-status]: https://pass.pears.com/
[Playwright-extension]: https://playwright.dev/docs/chrome-extensions
[Proton-fathom]: https://raw.githubusercontent.com/ProtonMail/WebClients/main/packages/pass/fathom/index.js
[Proton-license]: https://raw.githubusercontent.com/ProtonMail/WebClients/main/LICENSE
[Proton-repo]: https://github.com/ProtonMail/WebClients
[Psono-base]: https://raw.githubusercontent.com/psono/psono-client/master/src/common/data/js/extension/worker-content-script-base.js
[Psono-license]: https://raw.githubusercontent.com/psono/psono-client/master/LICENSE.md
[Psono-repo]: https://github.com/psono/psono-client
[Psono-worker]: https://raw.githubusercontent.com/psono/psono-client/master/src/common/data/js/extension/worker-content-script.js
[TeamPass-new]: https://teampass.net/extension.html
[TeamPass-old]: https://github.com/koios-sh/teampass-browser
[TeamPass-old-license]: https://raw.githubusercontent.com/koios-sh/teampass-browser/master/LICENSE
[Tusk-inject]: https://raw.githubusercontent.com/subdavis/Tusk/main/background/inject.js
[Tusk-license]: https://raw.githubusercontent.com/subdavis/Tusk/main/LICENSE
[Tusk-repo]: https://github.com/subdavis/Tusk
[Uno-license]: https://raw.githubusercontent.com/withuno/web-extension-oss/main/LICENSE
[Uno-package]: https://raw.githubusercontent.com/withuno/web-extension-oss/main/package.json
[Uno-repo]: https://github.com/withuno/web-extension-oss
[WHATWG-forms]: https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#autofill
