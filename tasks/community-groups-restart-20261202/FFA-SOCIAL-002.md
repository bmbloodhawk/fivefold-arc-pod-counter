# FFA-SOCIAL-002: Captured existing-account authority

Status: local code candidate ready for lead review. Assigned after accepted planning commit `80645fbd9292c79e20c08022c2b9538770e71135`, whose parent is public d833. The Community owner is the sole source writer in `C:/Users/nibay/.codex/worktrees/fivefold-arc-community-groups-restart-20261202`, branch `codex/community-groups-restart-20261202`. Old social WIP stays read-only. This is the bounded todo1a code foundation, not completed Community software or integrated auth/storage safety.

## Diagnosed closure and exact edit list, before implementation

- **Existing production file:** `server/src/account-history.js`: add only `existingAccount(providerSubject)` and `isAccountAvailable(accountId)`. Reuse private `subjectKey`, `accountPath`, `progressPath` and the supplied store's `read`. No new import or adapter. Leave ensureAccount, deletion, awards and ordinary account routes unchanged.
- **New production file:** `server/src/existing-account-authority.js`: reusable `ExistingAccountAuthority` with no imports. Depends only on the two methods above, with generic errors rather than Pod/conversation/billing concepts.
- **New focused test:** `server/test/existing-account-authority.test.js`: real AccountHistory on an isolated memory store plus deterministic held-read/error injection. No app/HTTP, provider credentials, hosted store or browser fixture.
- **This evidence/contract document only.** Accepted FFA-SOCIAL-001 documents remain frozen. No subscription, app/index/router, client, membership, content/admission or configuration file is in this edit list.

Read-only authority and test-design reviewers verified this closure against public AccountHistory and the corrected shelved references `2b3b0098` and `433f6d9a`. The latter's HTTP primitive-error normalization is a later wiring dependency and is not imported. No story/inbox/service dependencies are needed. Existing locked dependencies may be installed locally with lifecycle scripts disabled to run existing public regressions; manifests/lockfiles stay unchanged.

## Contract and threat boundary

The caller must already have verified a provider identity. This helper takes that trusted `providerSubject`, a captured account ID and a trusted operation. It does not accept a bearer credential, infer a provider identity from an account ID, or grant source/membership/entitlement authority.

`run(providerSubject, target, { capture = false }, operation)` observes mapping → live account/progression availability → mapping, freezes one account ID, invokes the operation with only that ID, and repeats the observations after every action outcome. Return `{ accountId, data }` only after successful final observation. Explicit initial capture can omit target; continuation/mutation callers must require the captured target and must not recapture a stale draft. Availability must be exactly true. No account is created or repaired. `existingAccount` alone is only a provider-mapping lookup, not authority; consumers must use the helper and their own source checks.

Generic helper errors: malformed arguments `400 ACCOUNT_INPUT`; absent target without capture `409 ACCOUNT_TARGET_REQUIRED`; missing/retired/replaced authority `409 ACCOUNT_TARGET_CHANGED`; failed account reads `503 ACCOUNT_UNAVAILABLE`. Dependency details stay hidden. Final authority failure supersedes stale action success or failure. Otherwise propagate the original action rejection, even `undefined`, null, false, zero or empty string; successful falsy data stays successful. Later HTTP wiring must normalize primitive/internal failures safely rather than expose them.

Assets at risk are old drafts/results attributed to a replacement profile and private account data leaking through errors. Abuse cases include A erased/recreated as B, deletion closing progression while a mapping remains, held old mapping/availability reads, malformed persisted account shapes, and dependency failures after a private action. Tests must deny these observed changes without dispatching the action as B.

This is an observed identity boundary, not a transaction: it cannot roll back an operation that already committed, detect every change between final observation and use, fix the pre-existing deleteAccount retry race, or replace future current-membership/admission/erasure fences. Successful validation reads whole account/progression records; it is not a bounded-byte or hosted performance claim. No runtime imports/activation, social routes or life-event work are added.

## Verification record

All commands ran locally in the isolated worktree using Node v24.19.0. Logs are local ignored artifacts under `output/community-groups-restart-20261202/`; no hosted target was involved.

| Check / exact command | Result / evidence |
| --- | --- |
| `node --test server/test/existing-account-authority.test.js` before production code | RED: exit 1, 0 passed / 14 failed. Account read methods and helper absent. `social002-red.log` |
| Same focused command after minimum implementation | GREEN: exit 0, 14/14, no failures/skips/cancellations. `social002-green.log`; this first green predates the added outage-matrix combinations, which the later regression run includes |
| `npm.cmd ci --ignore-scripts --no-audit --no-fund` | Exit 0, 39 existing locked packages installed locally. No manifest/lockfile change or install-hook execution. `social002-install.log` |
| `node --test server/test/existing-account-authority.test.js server/test/account-history.test.js server/test/competition-membership.test.js server/test/pod-ownership.test.js server/test/competition-http.test.js server/test/competition-tables.test.js server/test/pod-returning-credit.test.js` | Exit 0, 97/97, no failures/skips/cancellations, 626.6144 ms. `social002-regression.log` |
| `node --test server/test/pod-deletion.test.js` | Exit 0, 13/13, no failures/skips/cancellations, 455.2912 ms. `social002-pod-deletion.log` |
| Isolated mutation copies, run with `node --test --test-name-pattern <named case> .local/social002-mutations/<variant>.test.mjs` | Each of three mutants exited 1 with the intended AssertionError: swallowed falsy failures; missing final observation; missing trailing mapping reread. Actual production source was never mutated. Logs `social002-mutation-{falsy-failure,final-observation,trailing-mapping}.log` |
| `git diff --check`; runtime-consumer search in `server/src` and `client` | Passed whitespace check. Only the new helper definition and two new read methods reference this seam; no runtime consumer imports or calls it |

Exact mutation commands (each returned the expected exit 1, rather than a load error):

```powershell
node --test --test-name-pattern 'every falsy action rejection' .local/social002-mutations/falsy-failure.test.mjs
node --test --test-name-pattern 'final retirement or recreation' .local/social002-mutations/final-observation.test.mjs
node --test --test-name-pattern 'held final availability' .local/social002-mutations/trailing-mapping.test.mjs
```

The deterministic tests cover actual read-only AccountHistory with writes/creation/clock forbidden; absent/native-pruned progression; malformed/closed records; exact-true availability; invalid/missing targets; held initial/final progression and old mapping reads; actual deletion with the mapping still present; completed deletion/recreation; stable and retired falsy action outcomes; and generic dependency failures at every pre/post observation. No timing sleeps or external credentials are used. Callback results remain trusted source-owned data; the helper does not sanitize arbitrary operation output or grant permission to obtain it.

Two independent read-only reviews found no required issue and each passed the final 14 focused tests. Their candidate source/test hashes remained stable. The second reviewer also verified that exact-true availability and trailing-mapping mutations fail intended assertions. These are candidate/hash-bound review checks; lead acceptance and committed-ref verification remain separate. No full server/client suite was run for this isolated unused foundation; the lead schedules full combined integration checks.

Reviewed SHA-256 files:

| File | SHA-256 |
| --- | --- |
| `server/src/existing-account-authority.js` | `66EF8AA7E89D11620A7EE470AFA27939D682F5275E340B1A2ADA523F86C79CCB` |
| `server/src/account-history.js` | `AAF30067BCF583944D8607AF9A1E66C4ECEA29D76A25D10EACB324855CDFB41E` |
| `server/test/existing-account-authority.test.js` | `C5E20F8B94EDB321EF934CEF9150E0795DBE2E598F44F28359B4CD904DEA1A07` |

Durable local log SHA-256:

```text
C7DCA70BC55A2ADE0788A1A2D6858790348E2DD2CE7252D9520DF887A1A1729A social002-red.log
D38DE3EAC8AEECE423E92265212373BB4CEE5D57FB61EFD77B77777EE5DF50DF social002-green.log
4B5BBC122136C2269606F9C24BA58D0DF61BB9B3BE430127E5F08A877E1CD2F0 social002-regression.log
A7AAE67EA0084B0A7AC1031383D51FF5AFA3142115FFE6FDC3009203D39119D1 social002-pod-deletion.log
860521CC7659DC2DBD29F78951E219473D3BF95DA77B3E17F5C2777C03E7DEB4 social002-mutation-falsy-failure.log
4FF72F9AE6DEDF2EC3884654505439BA25E57156BA4EF4572C6383DBE2B7E821 social002-mutation-final-observation.log
6DC89DD51199E403447AF58C436C5A86D247EA3E2B41AB2EB860FCCF4F32A5D4 social002-mutation-trailing-mapping.log
```

## Dependency handoff and remaining limits

Subscriptions can later consume the same `ExistingAccountAuthority`, capturing an existing profile explicitly once and requiring that target for subsequent work. Keep entitlement/payment checks and setup-definition/source permissions separate; do not duplicate mapping lookup/availability logic or use ensureAccount for stale mutations. The social owner adds no paid gate. Ordinary group communication/plans/safety remain Free under the retained contract.

Future social or subscription routes must verify provider identity, restrict which entry can capture, enforce their own membership/organizer/entitlement rules, sanitize thrown primitive/internal errors, and fence writes/deletion in their source store. Those app/index/router integrations are serialized by the lead. No primitive-error HTTP normalizer, content route, plan/chat store, client screen, membership change or billing action is part of this candidate.

Native Firebase, real provider sign-in, hosted services, physical devices, cache behavior and atomic commit/rollback were not exercised. Existing account deletion behavior was left intact, including its separate known retry/retarget risk; this helper does not fix it. The available progression read still consumes the whole record, and a successful wrapped operation uses eight account-storage reads. No runtime import, feature activation, gameplay event work, new background process, deployment, push, hosted write, onboarding, spending or outreach occurred. Full Community implementation remains unfinished.
