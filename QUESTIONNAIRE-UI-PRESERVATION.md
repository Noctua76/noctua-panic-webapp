# Dynamic questionnaire presentation correction

Scope: `questionnaire/guard-ui.js`, a scoped stylesheet and its versioned index link. The existing dark Guard palette and legacy assistant controls are the visual reference. Each question has a separate card, full-width SHORT_TEXT/LONG_TEXT control, explicit requirement badge, help/error text and its own Unicode character count. Counts synchronize with restored model values without changing answers. Incident/state/custody messaging and submission/retry controls are styled; errors remain safe text.

The secure engine, cryptographic protocol, encrypted IndexedDB custody, API methods/headers, validation, version binding, submission/receipt verification, session lifecycle, patrol logic, push handlers and service worker are unchanged. Existing controller button/fieldset conditions and submit/initialize/update calls are retained. The successful-submission notice is presentation only; CLEARED removes all visible text on session change.

`questionnaire/guard-ui.css?v=__BUILD_VERSION__` is replaced by the existing Pages preparation step. The worker remains network-only; no CacheStorage/offline-shell capability is newly claimed or implemented. Browser tests verify the linked versioned CSS through the actual worker. A CI-only isolated packaging rehearsal executes the existing preparation script verbatim using synthetic build identifiers; it never deploys.

Verification uses synthetic incidents only: three-question and twelve-question snapshots, required/optional controls, long text, 320/360/390/430px, per-field/restored counters, loading/failure/conflict/retention states, actual WebCrypto/IndexedDB, required validation, optional omission, failed submission/retry, online authenticated recovery after offline local custody and session clear. Fixtures use only local HTTP endpoints and synthetic identities; unexpected external requests are blocked.

No Backend change, migration, production mutation or provider dispatch. STOP at independent merge acceptance.
