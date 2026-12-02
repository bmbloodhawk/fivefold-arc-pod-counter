# FFA-SOCIAL-001 source evidence

Collected December 2, 2026. This is a local Git/source/planning audit, not a live deployment or physical-device verification. All paths below are repository-relative unless an absolute worktree is stated. Source anchors refer to the nominated commit, not line numbers in another branch.

## Git and preservation

| Check | Observed result |
| --- | --- |
| Public base | `d833d0a507db9926343626065879ce7fbd219a30` — record agreed ties for final two players |
| Public and rollback tree | Both `33f7d1d9c1c86a321a1962d9b1f3ff1d975213c1`; rollback commit `6e94d1b4515bd98f2e4c088ce8d22a8cf4bbb050` |
| New planning worktree | `C:/Users/nibay/.codex/worktrees/fivefold-arc-community-groups-restart-20261202`; `codex/community-groups-restart-20261202`; created clean at d833 |
| Clean reference | `C:/Users/nibay/.codex/worktrees/fivefold-arc-clean-restart-20261202`; d833; clean during diagnosis |
| Preserved social reference | `C:/Users/nibay/.codex/worktrees/fivefold-arc-pod-community-20261130`; `codex/pod-community-social-20261130`; HEAD `692751c6172fec396db8b37901577a4a1bdf28fe` |
| Common ancestor / divergence | `d0a5455da0a5a4ceebbdfc02e335aabbffacaee4`; `git rev-list --left-right --count d833...692751c6` => `1 82` |
| Original default checkout | OneDrive project path; HEAD `ad73b866a9265ee5f4c8fb19250ea3d742a16724`, `codex/public-reliability-keepalive`; many unrelated tracked/untracked changes. Inspection only |

Preserved WIP observed before document writing:

```text
 M client/competition-ui.js
 M client/pod-social-account-request.test.mjs
 M client/pod-wall.mjs
 M client/pod-wall.test.mjs
?? client/pod-inbox-hub.test.mjs
?? client/pod-inbox.mjs
?? client/pod-inbox.test.mjs
```

The managed desktop worktree request did not return an operation ID. Its waiting orchestration cell was terminated. Before native Git creation, registered worktrees, directories and active matching Git commands were checked; no new managed worktree or matching creator was found. Native `git worktree add -b codex/community-groups-restart-20261202 <new-path> d833...` succeeded. No desktop attachment or cancellation of an unknown app operation is claimed.

## Public owning sources checked

- `client/competition-ui.js:265`: Pod home. Play, History, Pod menu, Invite members, Tables now. At 278, Tables now explicitly states app contact does not confirm store presence; at 295, immediate Table play; at 316, member management; at 414, history/result operations.
- `server/src/competition-http.js:7`: signed Pod routes, invite preview/redemption, activity and member actions. Pod membership is not a guest Table capability; deletion is environment/storage gated.
- `server/src/competitions.js:293`: current-member getPod; at 299, conditional deletePod; at 421, joinPod; at 448, membership changes; at 499, account erasure. `pod-ownership.js` owns owner succession.
- `server/src/competition-tables.js:166`: activity walks this server's already loaded rooms and recent connections without reviving recovery records. `:69` separates seat proof from group membership.
- `server/src/app.js:2246`: ordinary account authority calls `ensureAccount`. At 2425, account export currently uses account history; at 2426, account deletion awaits competition erasure before private account removal. New authored social content needs explicit export/eraser integration.
- `server/src/account-history.js:905`: deletion rereads the provider mapping, so longer cleanup needs a captured deletion target rather than deleting whichever replacement account a later retry finds. `competitions.js` finishes Pod cleanup after a durable tombstone and before removing directory references. `client/app.js:1278` has profile-epoch guards in export/delete flows to preserve when extending outcomes.
- `server/src/index.js:36`: separate privacy store/eraser remains available even if competition routes are disabled. No social worker is required for that existing behavior.
- Public source search and file inventory found no private chat, meetup planner, public Pod directory or LGS declaration module. Incidental uses of “discovery” in storage recovery or client context observation are unrelated.
- `git diff d833 692751c6 -- client/realtime.js`: shelved branch lacks public protocol 3 and `declareTie`. `client/tournament-refresh.mjs` is identical between those commits.

## Preserved references and their limits

Old worktree `tasks/pod-community-v1/HANDOFF-2026-12-02-PAUSED.md` records the explicit pause and supersedes earlier execution wording. `HANDOFF-2026-12-02-INBOX-UI-WIP.md` later says full-goal ACTIVE; its implementation direction is now superseded by the latest user pause/reset and FFA-SOCIAL-001. Neither file is edited. Historical goals, terminal handles and test totals are not new execution instructions or current proof.

Retained reference contracts:

- `spec/SPEC-pod-chat.md`: new current members read retained history; author/admin removal and account/Pod erasure; no automatic 30/90-day expiry. Captured-account chat is local, default-off; not a hosted claim.
- `spec/SPEC-social-account-authority.md`: documents old plain social authorization through `ensureAccount`, allowing an old A draft to publish as recreated B; specifies frozen existing-account authority. Treat its loopback report as historical evidence and repeat the scenario after extraction.
- `spec/capability-map.md:55-60`: broad plans include RSVPs/capacity and discovery has an old challenge prerequisite. The new bounded milestone removes those prerequisite edges, preserving future scope.
- `tasks/pod-community-v1/todo.md:79`: structured plans are still unchecked and host-confirmation versus automatic reservation has no answer. This does not prevent a simple when/where announcement.

Inspected commit/file reference set (full IDs are resolvable locally):

```text
2b3b0098acbc207db159aaacb9009cb173d7a111  captured-account server authority
433f6d9a687ea2bb12fcdd70713a418382df60bc  explicit failure flag / primitive failure correction
e975542710e6c685834ed7899e24d5f57bdc0647  captured-account client requests
9cd220f1e13012410b6d46c876e681d0714037ca  bounded history windows
2ae74d2c38c6fb7820a9d76a3b9dfd92d4b2b5a9 erasable chat content
25359c5a8673880d525dcfc049d30f878d549042  chat admission/index/service/owned export
c0de0fa53294777332e0519e769fe2965ab23e11 chat HTTP boundary
3281462dde3ea1e355f342915477e916a81aa238  chat module/view/client flow
728dc9d17b172665636fb0db643bee1d2347774e phone/native-handler QA scenarios
```

Reference granularity: commit diffs/file lists and owning chat/account/service code were inspected by the social owner and read-only reviewers. This is not a dependency-complete import approval. In particular, current `pod-social-service.js` imports `pod-story-values.js`, `pod-moment-story-values.js` and `pod-deck-note-values.js` as well as content/reference/index/limiter modules. `pod-chat.mjs` imports the view and public-identical refresh helper, and requires captured `requestSocial`. It cannot be wired to an unbound raw request function. No inbox/WIP source is a port candidate for this milestone.

The first authority commit (`2b3b0098`) uses `if (failure)` and can swallow falsy thrown values. The later `433f6d9a` diff adds the explicit failure flag and preserves the final authority observation. Use the corrected pattern when extracting; neither commit alone supplies public's missing prior existing-account helper or the complete HTTP/storage boundary. The chat core commit (`25359c5a`) similarly predates chat HTTP dispatch (`c0de0fa5`).

## Checks performed and limits

Independent read-only reviews by authority QA, client authority review and goal/scope review covered public membership/seat separation, existing phone navigation, selective chat references, stale goal instructions, and the Free/Host interface. No app code was written by reviewers.

Authority QA ran `node --test server/test/competition-membership.test.js` in the clean reference: exit 0, 11 passed, no failures/skips/cancellations, 108.992 ms. These are local unit checks of existing membership, not chat/meetup behavior.

The planning owner attempted this broader baseline command in the new worktree:

```powershell
node --test server/test/competition-membership.test.js server/test/pod-ownership.test.js server/test/pod-deletion.test.js server/test/competition-tables.test.js server/test/pod-returning-credit.test.js
```

Result: exit 1, 11 membership assertions passed; four other test files failed to load because this fresh worktree has no installed `qrcode` package, imported by `studio-release-api.js`. Node v24.19.0. No application assertion failure was reached in those files. Dependencies were not installed for this docs-only assignment. This is incomplete baseline regression evidence; install locked existing dependencies in the later implementation checkout before claiming those checks pass.

Source-only review also identified existing deletion/succession/guest/blocked-competition-storage/returning-seat tests. These were not newly proved by the failed broader invocation. Historical chat/browser/full-suite totals on the preserved branch do not verify this public-based slice. No new browser, real provider, hosted storage, physical phone, cross-device or deployment check was performed.

## Planning-document and preservation checks

The scope reviewer identified two issues, both corrected: planned LGS announcements/declarations must not depend on unresolved RSVP reservations, and public-preview handling must not claim automatic detection of every private address typed into free text. Authority follow-up identified the primitive-failure correction and captured deletion-target requirement; both are now explicit in the plan. Client review added JSON/body-wait ownership and stale Back cleanup regression requirements, distinguished cancellation/removal, and clarified foreground Conversation refresh versus gameplay-view quiet.

After the full-definition clarification, all 79 proposal Markdown blocks were freshly read through the Page connector at sequence 6. The retained HANDOFF/capability map/plan/decision specs and historical baseline audit were read; reviewers inspected the exact local preview source. definition-traceability.md maps the complete required capability set, all seven settled decisions, proposal-vs-decision/implementation/test distinctions and genuine unresolved choices. The check caught and corrected overly broad first-draft private-logistics access. No earlier source artifact was edited.

The independent scope reviewer separately verified Page sequence 6, 79 blocks and all 24 referenced Page block IDs. Its final correction qualified broader deck uploads/attachments as future candidates without reopening the already retained optional owned-fact attachments; applied. Local checks resolved every Markdown file link, found no trailing whitespace and verified balanced fenced blocks in all four new documents.

Final client/reference review reported ready with no remaining material scope/reference conflict after the corrections; it checked mentions, optional GPS, owned deck attachments, all four challenge directions, distinct host authority and restricted logistics. The final staged whitespace check and explicit allow-list found exactly four new Markdown files under this task directory. All implementation tasks remain unchecked and unstarted; only this bounded handoff is complete and ready for lead review.

Internal milestone reporting to the lead was separately authorized by the owner's actual user message `01a2380b-18af-7180-9a5a-18de98d57b22` in CEO chat `01a2380b-128b-7de2-99aa-e96404059003`, retrieved with read_thread. It expressly authorizes direct project-chat assignments/follow-up and requires returned deliverables and evidence without user relay. The owner's later user message `01a2389a-8be1-7503-9884-29cc001f6ec1` also requests progress milestones. A ready-for-review source-reconciliation milestone was sent there; no external outreach or extra chat was created.

The initial staged `git diff --cached --check` passed for the first three documents; final scope includes four Markdown files after adding full-definition traceability. No application/configuration/dependency file is changed. Clean reference remained clean at d833. The preserved branch's status and seven WIP file fingerprints matched before/after document writing. SHA-256 snapshots:

| Preserved WIP path | SHA-256 |
| --- | --- |
| `client/competition-ui.js` | `4FC6DB4F256991865C046662C39B1E5B7BB13D6B828DCAF87EB00FA695B9A7A5` |
| `client/pod-social-account-request.test.mjs` | `1BA220AC220024B739D471970B75E31D88D6220C92F955AD396598870C3D324A` |
| `client/pod-wall.mjs` | `E82910A708350B1E7452C3B4C587C72E85AA85D7371F56A728D47C0376A736E8` |
| `client/pod-wall.test.mjs` | `BF7EC4C4F6349BBC217E6F8CFFDD114494B328604E0A1CE31FC27BDA13C87AD2` |
| `client/pod-inbox-hub.test.mjs` | `644BB88485845B1AD3BC5BF0F4411D3B348254A6BDAE62EA0A780350AC31AFE2` |
| `client/pod-inbox.mjs` | `0A15EC72B6ABA4DB4F9C7F55AF6F57923486FB1F49D0E6D42E87E83A49FE5DD2` |
| `client/pod-inbox.test.mjs` | `0A499AB5859F0ADD7EB2DA6B14E262C52FC6E6D18B9E24E2A408D64C6DE48D8B` |
