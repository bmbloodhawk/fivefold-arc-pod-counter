# FFA-PRIVACY-002 — unexposed fixed-target deletion coordinator

Ready for independent lead review. This is a local backend foundation, not the completed account-deletion fix.

- Base: tested integration `97baff3a9ddc1ba6a336b220e925997430c95d0e`.
- Branch: `codex/account-deletion-recovery-20261202`.
- Worktree: `C:/Users/nibay/.codex/worktrees/fivefold-arc-account-deletion-recovery-20261202`.
- Exactly four production/test files changed; no fifth process helper was needed. This handoff is the only documentation addition.

## Changes

`server/src/account-deletion.js` adds internal `AccountDeletion({ accountHistory, competitionEraser })` with `delete(verifiedSubject, { deletionId, targetAccountId })`, read-only `context(subject)` and read-only `inspect(subject, intent)`. The future route must verify the provider identity; this module does not accept or verify HTTP tokens.

A conditional per-subject journal, addressed by SHA-256 of the provider subject, retains immutable intent/target bindings outside the account cleanup paths. The journal contains only schema version, opaque deletion/account IDs, step numbers and timestamps. A new intent requires an observed owned target and availability. A matching bound intent resumes A even after mapping loss, replacement B, or closure; an exact completed replay performs no effects. ID reuse with another target conflicts. Missing mapping without a matching journal never proves previous cleanup finished.

Five ordered steps are checkpointed: close A progression/enrollment, confirm the required competition eraser's actual `{ erased: true }` result for A, purge the existing A private scope, conditionally detach only a mapping still equal to A, then mark complete. Pending/errors/unknown results do not advance. CAS results are validated against the exact computed journal, including binding and step state; callbacks preserve other intents and do not perform destructive side effects. Concurrent advanced state is preserved rather than regressed.

`server/src/account-history.js` adds `closeDeletionTarget`, `purgeDeletionTarget`, and `detachDeletionTarget`. They accept fixed targets, never call `ensureAccount`, and never substitute the current mapping. Detach uses conditional storage and verifies the returned acknowledgement. The existing subject-only `deleteAccount` and HTTP/client callers are unchanged.

`server/test/account-deletion.test.js` and `server/test/account-history.test.js` cover original-target retries, partial combined history steps, binding-before-effects, lost journal acknowledgements at every step, valid-shaped wrong ID/target/step acknowledgements, wrong-target helper receipts, pending/unknown erasers, completed A/new B intent separation, read-only inspection, callback purity, native ETag conflicts and process death/restart.

## Evidence

- Diagnosis semantic RED: both A/B requirements failed on the unchanged legacy implementation. Preserved at `C:/Users/nibay/AppData/Local/Temp/ffa-privacy-001-0fa3f59f5929448fb34c764ceec556c1/regression-red.log`; original probes and accepted contract remain beside it.
- New API tests were written before implementation; `.local/FFA-PRIVACY-002/contract-red.log` records expected missing API/module failures. These structural failures are not claimed as the semantic reproduction above.
- An interim test caught initial-admission lost-ack error normalization; corrected before final checks.
- Final command: `node --test server/test/account-deletion.test.js server/test/account-history.test.js server/test/existing-account-authority.test.js server/test/exploration-enrollment-races.test.js server/test/competition-http.test.js server/test/competition-identity-store.test.js` — **118 passed**, zero failures/cancellations/skips, 11,245.6949 ms. Log: `.local/FFA-PRIVACY-002/final-focused.log`. Source/test files were not edited during this run.
- An earlier broader check could not start the HTTP test file because the new worktree lacked `qrcode`. The accepted existing server dependency directory was linked by a local ignored junction after verifying identical lockfile hashes. No install or package/lockfile edits. The HTTP suite then passed 5/5; all six final files passed together as above.
- Real loopback REST tests reuse `qa/competition-rest-fixture.mjs` and the actual Firebase ledger's conditional update. Both native journal and unlink races produced real 412 conflicts. The journal race retained a different completed intent; delayed unlink preserved B.
- A disposable child process committed the native mapping unlink, withheld its acknowledgement, and was killed with SIGKILL. A fresh child resumed the same persisted journal after real `ensureAccount` created B. B's account/decks/games/mapping remained intact. Persistence here is in the parent REST fixture across caller-process death; no Firebase-provider or storage-process durability claim is made.
- Temp-only mutations: removing journal acknowledgement equality caused **7 assertion failures among 8 selected cases**; unconditional unlink caused **2/2 failures**. Four repository source/test inputs had identical SHA-256 hashes before/after. Runner, copies, logs and `mutation-receipt.json` remain under `.local/FFA-PRIVACY-002/`.
- Syntax checks and `git diff --check` passed. No full repository/server run was repeated for this unexposed slice; focused existing account, authority, enrollment, competition HTTP and native identity regressions were run.
- Independent read-only review of the actual coordinator, primitives, tests and handoff found no actionable correctness/security findings. The reviewer performed no edits, tests, UI or live actions. Lead acceptance remains pending.

## Pre-exposure gates

This is fixed-target recovery, not cross-record atomic admission or complete writer fencing. An owned mapping observation can precede a later mapping change; the journal still targets A exclusively. Existing account/deck stale writers and future setup/social eraser hooks remain required separate work. A coordinator `complete` receipt covers its listed steps, not a global promise that all data or every future store was erased.

Historical partial legacy deletions without a bound journal have no safe automatic target discovery. Before route rollout, an explicit compatibility/recovery treatment is required. Do not infer completion from a missing mapping, select the latest account, scan/backfill live data, or silently call legacy subject-only deletion as a fallback.

Later HTTP and actual-client migration must land together: pinned expected target at confirmation, stable intent across unknown results/reload, same-provider late-A result isolation from B UI, and fail-closed bodyless legacy requests. Release/cache pins belong to the lead. No HTTP, app/index, client, configuration, shared authority, gameplay/scoring or competition source changes were made here.

No provider/browser/hosted/physical-device acceptance, live data/service action, push or deployment occurred. All specialist and integration branches remain preserved.

## Required P2 follow-up: raced admission

Parent candidate `8b4d948b5d5629a6f733670f2fdcbf7b2039437a` could report `ACCOUNT_DELETION_TARGET_CHANGED` after initially missing its journal while an identical call bound/finished A and B was recreated. The lead's supplied probe was reproduced unchanged before editing (one semantic failure); its artifacts remain untouched.

When new-admission mapping/availability checks fail, the coordinator now rereads and validates only the exact subject-owned ID/target binding. A matching row resumes/replays original A. Failed authority never creates another binding; missing ID, mismatched target and foreign subject remain rejected. This does not add cross-record atomicity.

Five new repository cases were written before the correction: both mapping/availability replay windows and three rejection cases. RED: three failed, two passed. GREEN: five passed; unchanged independent probe one passed. The same six-file focused command above now reports **123 passed**, zero failures/cancellations/skips, 11,479.8078 ms. Syntax and diff checks passed. No full suite was run.

Evidence: `.local/FFA-PRIVACY-002/raced-admission/{independent-red.log,repository-red.log,focused-green.log,independent-green.log,regression-green.log}`. Follow-up changes only the coordinator, its test file, and this handoff. Independent read-only review found no actionable finding in the narrow delta; lead recheck remains pending. Read-only FFA-PRIVACY-003a migration notes were preserved while this correction took priority.
