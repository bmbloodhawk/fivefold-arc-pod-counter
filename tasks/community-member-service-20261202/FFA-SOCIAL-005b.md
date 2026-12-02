# FFA-SOCIAL-005b — Current-member service and composed history

December 2, 2026. READY FOR LEAD REVIEW; acceptance is not assumed. Unused internal server increment only.

## Exact source checkpoint

- Worktree: `C:/Users/nibay/.codex/worktrees/fivefold-arc-community-member-service-20261202`.
- Branch: `codex/community-member-service-20261202`.
- Exact verified combined base: `fb5bc6c254399c0ce0428844858f2dcf544e35ac`.
- Corrected code commit: `1b927e6c63092e08bdafecd56774a5114013e3c6`.
- Its parent `76da39e1740a4fbe593111f5b724c21e230978f2` is the initial candidate and remains explicitly unaccepted; use the corrected cumulative change.
- Exactly four source/test files below, plus this short report. No runtime consumer imports the new service.

## Change and trust contract

| File | Result |
| --- | --- |
| `server/src/pod-group-store.js` | Pure detached history request capture; shared bounded candidate scope/entry reader. Existing history DTO and point storage/retry/erase protocol retained. |
| `server/src/pod-group-registry.js` | Chronological history resolves candidate points through both enrollments, rereads them and applies final namespace filtering; observes whole-Pod closure after success/failure. Physical pg1 cursor retained through short/empty filtered pages; no refill scan. |
| `server/src/pod-group-service.js` | ExistingAccountAuthority plus canonical Competitions identity/readScope/member observations; only open may capture an existing account. Other calls require the frozen target. Create/own revise derive author from that target; staged records cannot be revised. |
| `server/test/pod-group-service.test.js` | 19 focused concepts using real account/domain/registry/point components, deterministic held/error boundaries and independent localhost REST/ETag adapters. Paging is in a TEST wrapper only. |

Service operations: open, history, create, reviseOwn. Input is captured before account awaits. Current reader membership brackets both source outcomes, stage-to-publish admission and the final account-helper awaits. Known errors receive fixed safe messages; unknown/falsy source failures become generic503. Final account errors retain precedence. Rows expose only id/kind/isMine/timestamps/revision/content; envelope intentionally includes the requester's targetAccountId. Other account IDs, source scopes, create/retry history, digests and registry routes stay internal.

Messages and meetups use the same accepted canonical point records. Exact current-operation retries, own revisions and cancellation retain one plan ID. Newly joined current members read retained history. An author leaving ends their access without erasing or filtering their retained posts. Ordinary social has no billing dependency or duplicate planner/RSVP store. Full Community scope and settled decisions are unchanged.

## Checks and review

| Check | Actual result |
| --- | --- |
| Test-first initial API RED | First two tests failed ERR_MODULE_NOT_FOUND before the service existed; tool evidence chunk8bf097. This is a missing-API failure, not a semantic regression; no separate raw log was saved. |
| Semantic RED for required review finding | Real stage committed and lost its ACK; unpublished revise unexpectedly succeeded. Named test0/1, exit1, Missing expected rejection. `.local/social005b-staged-revision-red.log`. |
| Corrected semantic GREEN | Published-read guard rejects the edit, preserves the exact staged record/retry evidence, and original create retry recovers the same ID; later published revision works. Named test1/1, exit0. `.local/social005b-staged-revision-green-selected.log`. An earlier nonmatching selector produced a file-only pass and is not counted. |
| New guard race matrix | Leave, leave+private failure, leave+falsy failure, author closure and Pod closure around held published read deny revision without changing its saved body/retry state. |
| Final focused command below |106/106 passed; zero fail/cancel/skip/todo; exit0;31462.2342ms. `.local/social005b-focused-final.log`. Earlier pre-correction104-pass log retained. |
| Syntax/whitespace | node --check on all four files; git diff --check and staged checks passed. Git LF/CRLF conversion notices only; no formatting rewrite. |
| Final TEMP-copy mutant | Disabled only the trailing membership condition in a temporary copy. Selected final-account-wait/leave test failed with Missing expected rejection (denied), exit1; production untouched. `.local/social005b-mutant-final.log`; temp path is in that log. |
| Independent read-only review | Found the unpublished-revision P2, reproduced in isolated memory, then approved corrected clean1b927e6c with no remaining required finding after reading exact fix/tests/logs/hashes. No suite repeated during re-review. |

```powershell
node --test server/test/pod-group-service.test.js server/test/existing-account-authority.test.js server/test/pod-group-registry.test.js server/test/pod-group-registry-native.test.js server/test/pod-group-store.test.js server/test/pod-group-store-native.test.js server/test/competition-membership.test.js server/test/pod-deletion.test.js
node .local/run-social005b-mutation.mjs .local/social005b-mutant-final.log
```

The three accepted gates are covered locally: frozen verified-account/current-reader access; bounded composed retained history and closure filtering; canonical own retry/revision/cancel recovery. Tests also cover account recreation, successful/private/falsy failed source work, safe DTOs, equal timestamps,47 physical rows in both directions, empty-page continuation, cross-Pod/direction cursor denial and author-A closure during author-B payload work.

## Frozen hashes

```text
B8F2BB9718E58277A3DC5BF4F84928DEAE4831639407E4DF525C10DDEF747AF5 server/src/pod-group-store.js
44EE9DA7015F178E9A3918830B793FCDA514801CDE5F2146D2B53BE6B4450D84 server/src/pod-group-registry.js
F11D514025BC201FD1689A738D8F93758308E0C62821CAB4F7F7AF060E0F0E23 server/src/pod-group-service.js
E5AE2228A1D826CA718F2F166B0C92599B295A04C1730B9AC893EE52A5BC2928 server/test/pod-group-service.test.js
D4CA9FB0E74D7F473CABFAD7DBC6DD204D01F637834C804A6F4D7E864B8C8989 .local/social005b-focused-final.log
73B3041E5EA86AF11B24A8CD72DFB267C9FA599A589524E24A0772A098043BEB .local/social005b-mutant-final.log
1F2A7120D76D4958DBDA7EC0031E8EE8BDAF36CAFDD18B53FF6640EEB828B1A9 .local/social005b-staged-revision-red.log
BD6663F4C31BC06326992C03854D6621A114C332199494CBF5817232AB6D308C .local/social005b-staged-revision-green-selected.log
```

## Limits and remaining exposure gates

Finite source/account/membership observations are not an atomic permission transaction or multi-author snapshot. A change after its last relevant observation can race the response; rejected acknowledgement does not roll back a committed write. Exact target/request recovery remains necessary. Do not claim zero physical writes after revocation. Page count is bounded; whole account/progression/directory reads and repeated point checks are not hosted latency/byte-cost evidence.

Before exposing new writes, compose fixed-target author close/drain and owned export with canonical account lifecycle; integrate Pod close/drain in common #finishPodDeletion before reference retirement, including read/list repair callers. The combined base ALREADY contains unused AccountDeletion at server/src/account-deletion.js: step2's fixed-target eraseAccount callback is a future composition seam, not permission to duplicate the coordinator or alter its journal. Current runtime DELETE/export remain legacy and were not changed. Cleanup/export must remain available with future social writes disabled; owned export includes left-Pod contributions but no other authors' history.

Individual author/admin removal, bounded canonical-ID-only resolution, safe author labels, HTTP/feature-off/rate-limit wiring, captured-target transport and UI/phone acceptance remain separate. Exact private addresses/call links still require later approved-participant ACL; no RSVP policy was inferred. No runtime, hosted/provider, physical-phone, browser, production or end-to-end acceptance is claimed.

The prior91c225c6 worktree and its ignored handoff/005a hashes remain unchanged and clean. Integrationfb5bc6c2 remains clean. Root/server manifests and locks matched accepted dependency targets before ignored junctions; no install/target writes or dependency/config changes. No full suite, shared account/app/index/route/client/subscription edits, live actions, push/deploy/publish, spending, outreach, data deletion/cleanup, new goals, old chats or monitoring. All owned tests/fixtures/subagents finished. Sources/tests are frozen for lead review; no additional handoff is needed.
