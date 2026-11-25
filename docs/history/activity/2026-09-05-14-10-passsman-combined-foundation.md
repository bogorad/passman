# Passsman combined implementation started

The operator asked for review and immediate swarm execution of `dpl-8gdn`,
then clarified that a finished product is not expected from this phase and
that each person's credentials can be assumed pre-generated for now.

The epic retains the supplied research's combined scope. Shared contracts,
the fixture corpus, and local document reconciliation now have separate
owners so they can proceed in parallel. Generation, controlled save/update,
OTP filling, manual field selection, site rules, mappings, localization, and
approved cross-origin frames remain in the implementation backlog.

The first wave builds the shared foundation. The host remains responsible for
credential selection and approval before extraction. Pre-generated credentials
are a transitional assumption; durable ownership redesign does not block this
phase. Chrome and Chromium are first; Firefox remains deferred and Corporate
remains excluded. The installed laptop session is not part of this change.

The first wave delivered shared TypeScript contracts and validators, a pinned
build foundation, all 88 scenario records, synthetic fixture pages and a
test-only Chromium extension. Integration review corrected composed-context
validation and UTF-8 message-size checks. HPE checks covered the schema and
fixture foundation; they did not prove production detection or filling.
