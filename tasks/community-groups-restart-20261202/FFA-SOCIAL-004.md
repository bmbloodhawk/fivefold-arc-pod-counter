# FFA-SOCIAL-004: Pre-body enrollment and scope closure

Status: local internal-registry candidate ready for lead review. Checkpoint after accepted point-store commit `c6d3897e184018a5023cdde73c07f4f097a29494`, on the existing `codex/community-groups-restart-20261202` isolated worktree. The underlying public restart base remains `d833d0a507db9926343626065879ce7fbd219a30`. This records the actual dependency/storage closure before production edits. Accepted evidence and old social WIP stay intact; the point module gains pure capture exports without changing its persistence/erasure protocol.

## Exact intended edit list

- New `server/src/pod-group-registry.js`: internal registry/enrollment facade. Imports only Node `createHash` and the accepted `PodGroupStore`. Uses supplied conditional `read/update` and bounded key `page`; constructs the real point store over the same injected adapter.
- Minimal extension of `server/src/pod-group-store.js`: pure scope/content/revision capture exports reuse its existing validation rules before enrollment. Its persistence/point-erasure protocol remains intact. This additional production file was identified and reported to the lead before editing; the total is two source and two test files.
- New `server/test/pod-group-registry.test.js`: memory/fault/protocol tests using the actual point store, not a success-only erasure mock.
- New `server/test/pod-group-registry-native.test.js`: public adapter + existing disposable localhost REST/ETag fixture, two independent facade instances.
- This task record. No account-history, app/index, HTTP, UI, billing, canonical account-deletion or old social module edits.

## Protocol and limits

Freeze the full `{podId, ownerId, createRequestId, kind}` tuple before awaiting. Owner is the captured account ID, never a display name or a current provider mapping. Register its metadata reference in BOTH captured-author and Pod namespaces before point-stage/body work. Hashes identify scope/reference metadata only; no authored body, place, title, body digest or credential enters a registry. A registry receipt is enrollment for cleanup, not membership, entitlement or permission.

Each namespace has a head with at most 256 bucket bits and fixed `b_<2hex>` buckets, each containing at most 128 reference slots. Head enrollment precedes bucket enrollment. Active peer buckets retain per-reference erased markers, preventing a delayed second-index registration from recreating a removed reference. An already saturated peer bucket with an absent key is itself a fence: no active operation can remove/evict slots, and after closing no registration is allowed. Cleanup can acknowledge that validated fence without inserting a 129th marker or becoming permanently blocked. The v1 cap of 128 is a protocol constant, not configuration: increasing it, active compaction/eviction, reopening a closed scope/bucket or deleting fences invalidates this absence proof. Any such change requires a reviewed compatible format/migration retaining a durable absence fence. Capacity rejects without eviction/expiry; these are unexposed engineering bounds, not customer policy.

Close a namespace head before cleanup, then freeze/close one registered bucket before processing at most the requested limit (maximum 20). A missing pending bucket receives a permanent closed fence. For each live reference, point-erase the exact tuple, tombstone its peer reference, then retire the closing bucket's witness. If the peer is already globally closing/closed and never registered that bucket, its head fence suffices. An enrolled but absent peer bucket must still receive a conditional marker/fence. Do not reopen a closed head or bucket. Retain cleanup evidence across any failed/unknown acknowledgement; completion requires every enrolled bucket to be closed/retired. Strict canonical acknowledgement equality follows the accepted point-store pattern.

An erased reference marker retains only its opposite namespace plus a binding checksum over that metadata and the reference key, not the raw author/request tuple or a payload digest. Even a marker must help fence its counterpart before its own retirement: the originating eraser might have lost the peer-marker ACK while its own raw tuple remains. This cooperative step prevents concurrent author cleanup from falsely completing with a raw counterpart left behind. Damaged routing metadata fails closed and requires repair. The checksum detects metadata corruption; it is not authentication against a privileged writer.

`stage` validates/detaches the scope and content before registry I/O, then enrolls both scopes before point creation. `publish` and `revise` also validate/capture their inputs before I/O. They and point reads require both live enrollments and check again after the operation, including failed outcomes. Closure can race a delayed point operation safely because the registered tuple remains discoverable and point erasure pre-tombstones even an uncreated locator. Direct use of the underlying point class bypasses this facade's enrollment contract; neither class is a public/member API.

Discovery pages one bucket at a time through native key queries, returning at most 20 slots' live references and a scope-bound cursor. Tombstones can make pages short/empty; no unbounded fill scan. Head reads are bounded to 256 bits; conditional bucket reads to 128 metadata slots. Native page lookahead may fetch 21/22 slots. Active bucket markers and retained head bits preserve continuation through removals; closing progress can advance past a retired bucket. This is hash-ordered discovery, not member conversation chronology or a snapshot of concurrent new registration.

Missing heads/buckets in protocol-reachable states can be closed safely. Arbitrary external deletion of a previously populated registry is corruption outside the protocol, not evidence that no data existed. Detected corruption blocks completion and retains repair evidence. No repair may infer a replacement account or discard unresolved references.

Completion means the closing namespace is drained, every enrolled point is permanently erased, and its known counterpart refs are fenced. Author-first repair metadata that never entered a Pod namespace may remain in its open author namespace if the Pod closed before its enrollment. It cannot produce a body because dual enrollment never completed; it remains discoverable for author cleanup. This is not a global orphan scan, and later Pod lifecycle/export must preserve that distinction.

## Remaining pre-exposure gates

Current membership/source admission, actual verified/captured account integration, canonical account/Pod lifecycle hooks, owned export, permissions/rate limits and member UI remain separate required checkpoints. Leaving a Pod must end access without triggering author erasure. Account-author cleanup uses a fixed captured account ID; canonical provider/account-delete repair belongs to the separate bug owner. Raw terminal scope IDs must not become browser endpoints. No social expiry, pricing gate, live service/configuration change, migration or background loop is introduced.

Raw point history remains unexposed: a later member-history reader must compose Pod/author enrollment/closure checks with current membership and canonical entry references. This facade currently wraps only point reads/writes and metadata discovery. Enrollment is not account authentication, membership or subscription entitlement.

## Verification and review

All tests use Node v24.19.0 and isolated memory or the existing disposable localhost REST/ETag fixture. Public FirebasePlaytestLedger adapters use fixture-only credentials/token; there is no real Firebase/OAuth/provider connection, live data write or schema cutover. Local logs are ignored artifacts under `output/community-groups-restart-20261202/`.

| Check | Result / evidence |
| --- | --- |
| `node --test server/test/pod-group-registry.test.js` before implementation | RED: 8 failed, missing new module. `social004-red.log` |
| Invalid-body/no-enrollment and saturated-peer negative cases before fixes | Behavioral RED: invalid body performed registry I/O; saturated peer caused cleanup capacity failure. `social004-boundary-red.log` |
| Concurrent lost peer-ACK before routed-marker fix | Behavioral RED: author completed while a fully enrolled raw Pod counterpart remained. `social004-peer-marker-red.log`; corrected case passes in `social004-peer-marker-green.log` |
| Registry plus unchanged point behavior command below | 49/49 passed, 0 failures/skips/cancellations, 31973.5071 ms. `social004-store-regression.log` |
| Final selected regression command below | 120/120 passed, 0 failures/skips/cancellations, 31286.4885 ms. `social004-final-regression.log` |
| Two independent final reviews | Each passed all 49 registry/point tests with stable hashes; no remaining required finding. The initial routed-marker completion defect and early publish validation gap were corrected before final review |

```powershell
node --test server/test/pod-group-registry.test.js server/test/pod-group-registry-native.test.js server/test/pod-group-store.test.js server/test/pod-group-store-native.test.js

node --test server/test/pod-group-registry.test.js server/test/pod-group-registry-native.test.js server/test/pod-group-store.test.js server/test/pod-group-store-native.test.js server/test/existing-account-authority.test.js server/test/playtest-ledger.test.js server/test/database-key-page.test.js server/test/competition-membership.test.js server/test/competition-tables.test.js server/test/pod-deletion.test.js
```

The new 30 registry tests exercise real point-store composition: both enrollments before any point write; partial registration/no body; missing head/bucket closure; exact retry and independent instances; fixed account/Pod isolation and recreated account independence; body and registry corruption; strict write ACK/canonical field order; saturated non-evicting peer absence; every unknown ACK phase; native held first/head/bucket writes; simultaneous closure with enrolled-but-absent peer bucket; held locator/body writes after cleanup; shrinking closing buckets; held saturation with real 412; caller mutation during held enrollment; final checks after held publish/revise/read; and routed-marker help with the original eraser stalled after a lost ACK. Known corrupt bodies erase via their registered tuple; corrupt references/routes preserve repair witnesses and block completion.

Five isolated in-memory mutations each failed the intended named test; production files were never mutated. Exact commands (intentional exit 1):

```powershell
node --test --test-name-pattern 'final scope observation rejects' .local/social004-mutations/final-observation.test.mjs
node --test --test-name-pattern 'concurrent author cleanup helps' .local/social004-mutations/peer-help.test.mjs
node --test --test-name-pattern 'fixed input and canonical write acknowledgements' .local/social004-mutations/candidate-ack.test.mjs
node --test --test-name-pattern 'damaged peer-cleanup route' .local/social004-mutations/marker-binding.test.mjs
node --test --test-name-pattern 'saturated non-evicting' .local/social004-mutations/saturated-fence.test.mjs
```

## Frozen candidate evidence and remaining limits

```text
A13EFCED434138CA321F2483452CA078A1EC21E5BCA54628477950DBC81C5AC8 server/src/pod-group-store.js
30B4A1A2E57640B70D6CA293F64040D88376C358749C887AE6329A3F772D4BF7 server/src/pod-group-registry.js
FABF6374A7C826F1981D5B05B6620537B0EA967994697864FAAE8A52A07294EA server/test/pod-group-registry.test.js
4BCDDC336D7C6C98C2615DC6EB17E343AC8E4C2331A323A7105EFE51A763A5B2 server/test/pod-group-registry-native.test.js

CB3A81F983269CC0BF132B7AF925755C5650FE260A3A58DE4D193F2CB1AF346E social004-red.log
C51DC5B44D32134CD2A306FA427B1925A9514E56C054321698FC0EAEEA13D401 social004-boundary-red.log
35A3D6FC0C105185F0CC27E2D346FC106D70748E24D9163014FA2D15529DA0AB social004-peer-marker-red.log
F57063EA7A9783F6EEB91E65681EAAFE77F71A3E5B48AC5FAC70896497EE267C social004-peer-marker-green.log
69B67BE7D94C09D5D2978836641554B0AA57EEA439799BA8DEE0CF9B7034DC6E social004-store-regression.log
1BF42A9AB5FB16B3F2B1E7299CF872F7DBED8F1459A4FE9E0AFADECCC3DD1DB4 social004-final-regression.log

8C7A614D16B6F44CB7798E7640557B55EFDA2D2510159A886AC3DCBD5746C70B social004-mutation-final-observation.log
AE9113EB3307922474103C3F8CD780BA6C8E195F9C94D41FA470D28A8628A2C1 social004-mutation-peer-help.log
EF2CA0F5B7617E902910A35FA1B7931D414CF56E0485407AD1460B413E93351E social004-mutation-candidate-ack.log
08E559DB50F9ED92C967C408EB167062AEEFE18F58925704817F98059913E2ED social004-mutation-marker-binding.log
A98D17D60E8B98D5E3E00985B998A4CF016D190E8B6C2BEB65078542100B5155 social004-mutation-saturated-fence.log
```

No full server/client suite, actual Firebase durability/restart, real sign-in, physical devices, hosted performance/cost, group UI or canonical account/Pod deletion flow was verified. Direct privileged writes/deletion outside the protocol and incompatible writers can violate its invariants. Scope and bucket reads are bounded, not free or small-byte claims; integration needs performance and lifecycle evidence. No new source authority, subscription gate, app endpoint, deployment, push, cleanup of existing work, outreach or recurring process. Full Community and the two-member conversation/meetup milestone remain unfinished. Return the clean local commit and freeze source/tests for lead review before proceeding.
