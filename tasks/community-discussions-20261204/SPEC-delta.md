# Spec delta: one Discussions area

Status: implemented and independently reviewed locally; synthetic mounted validation complete. User explicitly chose replies on every item. No deployment.

## Objective and confirmed scope

Replace the Feed/Messages choice with one Discussions timeline. Ordinary new text is an existing Feed post. Existing posts, existing messages and all meetups retain their literal IDs, owners, original locators, timestamps, edit/remove/cancel behavior and history. Every root supports its own public replies. Private invitation/consent state remains a separate, private flow attached to the meetup and is never encoded in public replies.

Base: clean `da9842c2b26fab89ba9ac50e1cf696a9d3f00148`, preserving the reviewed Messages reading buffer. Staging remains `859d4ddbd7efa389d0e078245a96c838454aecbd`.

## Current contracts and proposed composition

- Root sources remain `pod-group-v1/<pod>/entries` (message/meetup) and `pod-feed-v1/<pod>/posts` (post). No copied roots, rewritten history, migration, backfill or third social store.
- Add a read-only Discussions open/history projection. A `pd1` cursor binds Pod, descending direction and ONE original physical key. Fetch at most the requested limit from each source below that boundary, merge original physical keys and consume only the first limit. The next boundary is the last consumed physical key, including erased/staged/sparse rows; never refill. Timestamp ties sort by original ID. The cursor exists while either source has an unconsumed raw key or a native continuation. No merged-page cursor advances past unconsumed rows.
- Enrollment and name projection remain inside the existing registry/service pipeline. Discussions batches remain one-use and purpose/account/Pod bound. Final delivery uses metadata-only retention and fixed author witnesses after final account and canonical membership observations.
- Broaden comment parent validation to literal `post_`, `message_` and `plan_` IDs. Keep canonical scope field order and the existing post admission protocol unchanged, preserving every existing post-comment ID bit for bit.
- For a legacy parent: validate its exact published body/original key and author/Pod authority; prepare the existing per-child pending receipt; force a conditional ETag PUT of the exact original v1 locator bytes by returning a fresh clone (never the original object); reject closed or changed placement; only an exact successful ACK permits its child receipt to become admitted. Existing comment index/body publication still follows durable admission.
- A crash/lost ACK BEFORE the child admitted receipt leaves no published reply. If the parent is subsequently removed, exact retry may safely fail. AFTER durable child admission, exact retry recovers despite parent removal, including index/body/response ACK loss. This tradeoff does not alter existing post retry semantics.
- After durable legacy admission, persist a payload-free publication certificate at the existing feed thread's `parent.json` before indexing/publishing the reply. It contains only schema version, literal root ID, original physical key and admitted child ID. A bounded lookup must verify that child's durable admitted receipt against the certificate; the immutable first winner remains valid after its child/author is erased. It allows an anonymous removed-root marker to remain in the unified chronology. Erase-created staged/never-published roots must never gain publication evidence. Original v1 locator bytes never change shape.
- Explicit legacy removal may instead mint a `{schemaVersion,id,key,published:true}` historical publication witness, but only when that private removal invocation actually validated the exact original published body/scope/key. Persist it before canonical closure/drain; an erased drain-only route cannot mint it. This allows a removed empty legacy thread to redact immediately in live updates. Both certificate creators preserve and validate a legitimate first winner of either form; markers still require exact erased canonical placement. Generic erase never mints either form.
- Parent removal keeps independently authored admitted replies readable/editable/removable. Fresh replies are rejected after parent removal. Removed root markers contain only `id`, literal `kind`, and `removed`; no author/name/text/date/place/invitation payload resurrection.
- Live events reuse current authorization, fixed parent bindings, capability gates and bounded queues. No new payload categories or private invitation broadcasts.
- Successful public creates, edits, cancellations and removals publish only opaque event metadata; the existing one-use recipient pipeline freshly authorizes content or a strict anonymous marker. Legacy parent reply HTTP/live routes require both source capabilities; ordinary post threads remain Feed-only compatible.

## Client behavior

One Discussions entry and timeline, with Post and Announce meetup actions. Each root has a Replies toggle and reply composer. Existing meetup date/time/place validation and private invitation actions are reused. Keep first-content paint distinct from useful reading buffer; retain one-row open, paint opportunity, current viewport/look-ahead target, four extra automatic reads and five retained physical pages. Expanded replies, reply drafts/IME/focus, root edits and invitation panels protect roots from eviction. Account/Pod/nav/visibility/pagehide teardown clears all private UI and rejects late deliveries.

## Acceptance and verification

1. Mixed roots with ties, sparse/staged/erased rows and both exhausted/non-exhausted sources paginate without duplicates, omission or body-sized cursors; no broad read or refill.
2. Replies to every original root kind preserve parent-bound identity. Native ETag tests cover erase-before/after-CAS, 412 retry, failed/malformed ACK, pre-receipt crash, admitted-receipt/index/body/response loss, staged/unpublished denial and unchanged locator bytes.
3. Old post slot/receipt and existing membership/account/erasure/export/privacy tests remain intact. New-parent reply scopes export and erase through the existing owning registry.
4. Anonymous markers retain surviving replies after parent/author removal without raw content/name resurrection; final parent/account/membership closure denies stale payloads and source failures correctly.
5. Mounted synthetic 320/390/430 phone layouts exercise ordinary post + reply, meetup + public reply + private invitation, retained message reply, history/rolling window and late account/nav delivery. Record first paint separately from useful buffer and inspect screenshots. Physical phone/provider/PWA evidence remains explicitly unverified.

## Execution slices

- [x] Contract/persistence: focused failing tests; all-parent capture/admission/certificate/retention; mixed physical read projection. Verify the owning store/native suites.
- [x] Authority/transport: one-use Discussions registry/service/HTTP/live integration; export/erasure and strict DTO regressions. Verify affected service/HTTP/live/privacy suites.
- [x] Client composition: mixed request adapter and one mounted Discussions surface with reused meetup/reply behavior and protected bounded history. Verify affected request/view/host/SW suites.
- [x] Mounted evidence, independent preservation/phone/code review, cache pins, clean local checkpoint and concise handoff.

Commands: `node --test server/test/pod-feed-store.test.js server/test/pod-group-store-native.test.js`; targeted owning suites as each slice changes; `node --test client/pod-group-request.test.mjs client/pod-feed-request.test.mjs client/pod-group-view.test.mjs client/pod-feed-view.test.mjs client/pod-history-loading.test.mjs`; `git diff --check`; syntax checks for changed JS/MJS. Use existing isolated Chromium/loopback fixture scripts; add no dependencies.

Completed runtime candidate: `6c8dbd0b666d7ace222bbe4a4e1128580c12e966`; final packaging changes this document only. Independent backend and client reviews approved their exact source. The latest 221 affected client checks passed; earlier owning coverage included 278 backend checks and 11 actual app/loopback REST tests. Mounted QA preserved the 75-record old-schema baseline before intentional synthetic mutations, exercised replies on every original kind, retained the existing private invited/version2 state separately, and passed removal, held-read, protected history/IME/rolling and Back/account-retirement cases. Initial 320/390/430 layout receipts are explicitly reused from the preceding candidate; correction and interaction evidence is fresh at the completed runtime ref.

One native 390px disposable loopback REST/ETag sample measured the first painted-row opportunity at 1.013s and the seven-row useful buffer at 5.686s, with 420 page GETs plus 22 separate stream GETs, zero writes and an unchanged stored-state hash. This substantial background-buffer cost is not a matched performance regression result or physical-phone/provider timing claim. Thirteen runtime files and six loaded scripts were reconciled; all owned QA processes/listeners were closed. Physical phones, real provider sign-in, installed-PWA activation and hosted behavior remain unverified. Detailed receipts and the completed handoff remain in ignored `.local` artifacts.

## Boundaries and compatibility

Local reversible work only. Preserve unrelated/dirty work; no pushes, deployments, live configuration, paid plan, real data writes or messages. Subscriptions remain paused. Existing routes remain strict for their existing clients; only the new projection returns mixed roots. After new-parent replies have been written, `859` is not a safe full backend rollback because its strict parent validators do not understand those new scopes. A future rollback must retain the additive compatible backend while reverting/disabling the new UI. No new-parent records exist merely from preparing this local candidate.
