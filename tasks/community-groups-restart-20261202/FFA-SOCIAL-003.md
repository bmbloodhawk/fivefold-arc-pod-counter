# FFA-SOCIAL-003: Internal erasable group-content storage

Status: local internal-store candidate ready for lead review. Checkpoint after accepted `8f59db1720e8cb43b82a593c0827a2e9096a785e`, on `codex/community-groups-restart-20261202` in the existing isolated restart worktree. This document records the dependency diagnosis before production edits. Accepted authority/planning files and old social WIP stay unchanged.

## Exact closure and edit list

- New `server/src/pod-group-store.js`: one internal store, importing only Node `createHash`. Requires supplied `read`, synchronous-callback conditional `update`, and bounded key `page` methods. Public FirebasePlaytestLedger already provides these; no old social module is imported.
- New `server/test/pod-group-store.test.js`: isolated memory/fault tests.
- New `server/test/pod-group-store-native.test.js`: two independent public FirebasePlaytestLedger adapters against the existing disposable localhost REST/ETag fixture, with synthetic tokens only.
- This task report. No account-history/helper/app/index/client/router/configuration/schema-cutover changes.

The preserved body/reference/index modules are references, not port dependencies. Their shared schemas pull in stories/moments/deck notes, and full author/Pod closure requires registries and lifecycle composition. Read-only reviewers checked the public CAS/page primitives and these boundaries before implementation.

## Internal storage contract

Canonical identity binds `{podId, ownerId, createRequestId, kind}`; owner means the captured account, not a display name or mutable Pod role. Message and meetup IDs use distinct prefixes; a meetup's ID is its future canonical planId. There is no second plan/roster/discussion. A fixed locator freezes the server-created ordered key, while the ordered leaf contains the canonical erasable body and retry data. The locator contains only schema/state/key, never authored text or its digest. History pages canonical leaves directly, so edits never move an entry or create a second publication projection.

Methods: `stage(scope, content)`, `publish(scope, expectedRevision)`, `revise(scope, {requestId, expectedRevision, content})`, `readPublished(scope)`, `erase(scope)`, and `history(podId, {limit, cursor, direction})`. Strict content is either literal message text, or meetup title/start instant/IANA timezone/typed public-venue, coarse-private-area or remote-service label/status. No private-address/access-link/coordinates/attendance/RSVP/host-selection fields are accepted. Free text is not a reliable address detector. Cancellation is a retained meetup status; erasure removes content.

An exact current-operation retry recovers the frozen revision/time. After a newer revision, an older operation returns conflict and never reapplies its body; no old acknowledgement recovery is claimed. An erasable set of at most 128 used request IDs prevents reuse. Capacity fails explicitly without eviction, deletion or automatic expiry; this is an unexposed storage bound, not billing or an approved user-visible edit limit. A later service contract must handle or extend that bound before exposure. Digests, retry data and text live only inside the erasable leaf; published admission references must use opaque ID/revision, not content hashes.

Erasure closes the locator first and retains its key as a cleanup witness, then replaces the exact leaf with a permanent minimal tombstone before acknowledging. Each write acknowledgement must match the final conditional candidate after canonical validation; equivalent JSON field order is accepted. Unknown acknowledgements are retried against the same locator/leaf. Missing records can be pre-tombstoned. A damaged body is erased without parsing it; damaged locator metadata fails closed and requires repair rather than false cleanup acknowledgement. Returned data is detached. Input is captured before awaits; CAS callbacks do not consult clocks or mutate input.

History processes at most 20 canonical rows per call, with stable creation-time/ID ordering and Pod/direction-bound cursors. The public native adapter fetches up to 21 rows initially or 22 with a cursor, including its boundary/lookahead. Staged/erased rows can produce short or empty pages with a continuation; do not scan unboundedly to fill 20 visible entries. This is current canonical history, not historical revision snapshots or an atomic multi-record snapshot.

## Required next dependencies and limits

Point tombstones protect known records only. Full author/Pod erasure still requires pre-body discovery registration, irrevocable author/Pod closure fences, late-registration handling and resumable cleanup, followed by lifecycle/export composition. The next registry must preserve the known scope locator `{podId, ownerId, createRequestId, kind}` before calling stage, so cleanup can call erase even after body corruption; an opaque-ID erasure adapter would need a separate reviewed extension. Registering only after stage is unsafe. Registry metadata must be removed/closed safely as part of lifecycle cleanup; no authored body/digest belongs there. Current-member admission, verified account authority, organizer/entitlement permissions and source-store commit fences are not granted by this primitive. Initial stage/publish and every revision need trusted source authorization/admission in the later composition; the store does not verify it. No runtime consumer or route may expose this store before those checkpoints pass.

No automatic chat expiry, new pricing gate, old schema migration, live data write, provider onboarding or background work. Full Community and the first two-member feature remain unfinished. Verification and review results follow below.

## Verification and corrections

All checks use Node v24.19.0, local memory or the existing disposable localhost REST/ETag fixture. The public adapter uses a synthetic fixture-only token; no real Firebase/OAuth/private key or hosted service was used. Local logs are ignored artifacts in `output/community-groups-restart-20261202/`.

| Check | Result and log |
| --- | --- |
| `node --test server/test/pod-group-store.test.js` before production module | RED: 8 failed, 0 passed, expected missing module. `social003-red.log` |
| Boundary regressions before fixes | RED: valid offset zone was accepted; undefined page cursor was accepted. Fixed strict IANA shape and page response validation. `social003-boundary-red.log` |
| Review cleanup-key regression before fix | RED: a valid-shaped but wrong locator ACK created an orphan leaf (stage) or skipped body erasure (erase). Exact-candidate ACK comparison now fails before an incorrect key can be used. `social003-ack-red.log` |
| Reordered-ACK regression before fix | RED: equivalent placement fields in another order caused a false storage error. Explicit canonical placement order fixes it. `social003-order-red.log` |
| `node --test server/test/pod-group-store.test.js server/test/pod-group-store-native.test.js` | Final 19/19 passed, 0 failures/skips/cancellations; 5786.7496 ms. `social003-final-store.log` |
| Final selected regression command below | 90/90 passed, 0 failures/skips/cancellations; 6563.489 ms. `social003-final-regression.log` |

Exact selected regression command:

```powershell
node --test server/test/pod-group-store.test.js server/test/pod-group-store-native.test.js server/test/existing-account-authority.test.js server/test/playtest-ledger.test.js server/test/database-key-page.test.js server/test/competition-membership.test.js server/test/competition-tables.test.js server/test/pod-deletion.test.js
```

Five isolated mutation copies of final source each failed the intended named test: removing revision CAS, allowing oversized pages, ignoring the body checksum, accepting a different conditional-write ACK, or restoring property-order-sensitive placement checks. Production source was never mutated. Exact commands (each intentionally exits 1) are:

```powershell
node --test --test-name-pattern 'independent native creates' .local/social003-mutations/revision-cas.test.mjs
node --test --test-name-pattern 'strict scope/content/cursor bounds' .local/social003-mutations/page-bound.test.mjs
node --test --test-name-pattern 'valid-shaped body tampering' .local/social003-mutations/body-integrity.test.mjs
node --test --test-name-pattern 'valid-shaped locator acknowledgements' .local/social003-mutations/candidate-ack.test.mjs
node --test --test-name-pattern 'reordered JSON fields' .local/social003-mutations/locator-order.test.mjs
```

Mutation logs are `social003-mutation-<name>.log` in the same output directory. Their generated test copies import the final module through a data URL and public baseline fixture modules through absolute file URLs; no application import or runtime setting changes.

Coverage includes independent adapters racing same create and one-revision corrections; actual 412 retry after held stage/publish/revise loses to erasure; lost acknowledgement at placement, stage, publish, revision, erase-locator and erase-body; exact current versus stale older retries; owner/Pod/kind namespaces; cancellation versus erasure; malformed shapes and correctly shaped checksum changes; body corruption cleanup; detached outputs and input mutation during I/O; equal timestamps, staged rows, more than 20 retained entries, erased cursor anchors and strict short-page continuation; capacity without eviction; and held body reads suppressed after locator closure.

The checksum is integrity validation, not authentication against a privileged writer. Source authorization is still mandatory. History is not a linearizable multi-record snapshot, and a later author/Pod lifecycle needs its own observation/commit fences. No full server/client suite, actual Firebase persistence/restart, real sign-in, physical device, hosted delivery, UI or release validation was run. Full integration checks remain lead-owned.

## Review and freeze

Initial review found the locator ACK bug and a checksum-test gap. Both were corrected and regression-covered; a second review caught the property-order compatibility defect, also fixed with behavioral RED first. The final two independent read-only reviewers each passed 19/19 with stable source/test hashes and no remaining required finding. One review report is `.local/ffa-social-003-goal-review-20261202T140123566/report.json`.

Final reviewed source/test SHA-256:

```text
7E5F913FC9432A26AFAE1F046319FC4DB7541ADCDF96C1603583774D4FEE1505 server/src/pod-group-store.js
A2BB923F48435DB1C270E1BF26D80E64D2C512DD13AA7895D6996D99D79CDABA server/test/pod-group-store.test.js
C233EDC7A4E3A76E309C848D5D49E407599DDF91024C65E7A59BD198B1AA9464 server/test/pod-group-store-native.test.js
```

Local evidence SHA-256:

```text
7CE30679254E349DE10CD14DE078722F461C0503FF636F074583C6149D04CB59 social003-red.log
237ED752D09F6746CDD58C05359B34CE4BFFC2D9528C28A162D0C49B6C0AE063 social003-boundary-red.log
4D30230DE4CDC2DF2A16C7472750EE017597BD73A0FDB9542BA113485931346D social003-ack-red.log
69B82D67AB8102EAF9C79D77873E07EE6A7C0239E10FC5A7192005E98EBE3AEA social003-order-red.log
77A88F16C54B48C230DF46AFE583152537E45B6F360A5B590472766FA9A2B234 social003-final-store.log
1FFC7D03FC41A9A7F8035FFDFFB782AD61F510C2FE0B52B887D1426EBE63530D social003-final-regression.log
```

This checkpoint is only internal persistence and known-record point erasure/history. Source/tests are to be frozen at the returned clean local commit for lead verification. Author/Pod discovery and closure, current-member admission, lifecycle/export, and the first two-member group flow remain unfinished required work. No public/staging/provider data, service configuration, deployment, push, spending, outreach, cleanup or recurring process changed.
