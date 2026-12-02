# FFA-SOCIAL-001: Public-baseline community restart

Status: bounded diagnosis and implementation assignment, December 2, 2026. No application implementation or release is authorized by this document. The project lead assigns the next local code slice. Social implementation has one accountable owner; subscriptions have a separate owner.

**The code baseline resets; the agreed product definition does not.** The complete retained roadmap and settled decisions are traced to the freshly read proposal, prior handoff/specs and latest requirements in [definition-traceability.md](definition-traceability.md). This plan sequences the next deliverable; it does not replace the full Pod/Community definition or declare it complete.

## Restart authority and baseline

The latest user pause/reset and the lead's new bounded assignment supersede the preserved full-goal continuation instructions. The old goal stays paused. Do not reactivate a goal, resume inbox work, create continuations, or treat a historical ACTIVE statement as permission. Preserve the old tracker/specs and WIP as reference.

- Start: public `d833d0a507db9926343626065879ce7fbd219a30`.
- Staging rollback `6e94d1b4515bd98f2e4c088ce8d22a8cf4bbb050` has the same Git tree, `33f7d1d9c1c86a321a1962d9b1f3ff1d975213c1`. These are supplied release identifiers, locally verified for source identity; no hosted deployment was checked here.
- Planning branch: `codex/community-groups-restart-20261202` in `C:/Users/nibay/.codex/worktrees/fivefold-arc-community-groups-restart-20261202`. Base HEAD is d833; a later docs-only commit records this handoff.
- Preserved reference: `C:/Users/nibay/.codex/worktrees/fivefold-arc-pod-community-20261130`, HEAD `692751c6172fec396db8b37901577a4a1bdf28fe`, with partial inbox UI WIP. Read only.
- Clean reference: `C:/Users/nibay/.codex/worktrees/fivefold-arc-clean-restart-20261202`, d833. Original OneDrive checkout is old/dirty; never implement there.

The branches diverge by one public-only and 82 shelved-only commits. The public-only agreed-tie feature includes table protocol 3 and `declareTie`; copying the old hub/app/realtime/index/service worker wholesale would regress it. No blanket cherry-pick or 82-commit merge.

## Capability map

“Public” below means source at the nominated public commit, not a new live or device test. Detailed anchors and inspected reference commits are in [evidence.md](evidence.md).

| Requested capability | Public d833 | Preserved branch only | Missing / next work |
| --- | --- | --- | --- |
| Belong to private Pods; group roles and invites | Multiple Pods, active membership, Owner/Admin/Member, invite preview/redemption/revocation, leave/remove and ownership succession | Social access builds on the same authority | Reuse; do not create another membership system |
| Open a group while preserving Play/history/member tools | Pod home exposes Play, History, Invite members, Pod menu and Tables now; results/ratings and seat proof exist | Additional wall/chat and partial inbox destinations | Add one Conversation destination; retain existing functions |
| Member conversation | No conversation routes, storage or UI | Captured-account chat, bounded history, exact retries, foreground delivery and removal; separate wall/story/deck systems; partial inbox UI | Extract only dependency-reviewed chat/safety pieces and verify on d833 |
| Announce a meeting with when/where | No future meetup planner; Play creates/joins a Table now | No canonical structured meetup implementation; broad plan/RSVP work remains unchecked | Build one private structured announcement in the conversation, with stable plan ID, timezone and edit/cancel |
| Another member reads it; former/non-members cannot | Current membership already gates Pod data, not yet new social data | Social membership, account fences and erasure patterns | Apply current membership to every social read/write; test revocation and races |
| Discover nearby opt-in Pods / come-play invitations | No public Pod directory or public meetup publication | Specs/proposals; no completed source implementation identified | Separate opt-in public projection, coarse-area/venue search, controlled newcomer flow |
| Know who plans to play / says they are at an LGS now | Tables now is private recent app connections on this server's loaded rooms; explicitly disclaims store presence | Future discovery/plans vision; no LGS attendance implementation identified | Explicit planned vs playing-now declarations, separate visibility, timestamp/expiry/withdrawal |
| Data lifecycle / safety | Pod/account erasure, ownership checks, private DTOs and guest/seat boundaries exist for existing data | Separately erasable social bodies, admission/reference/index/export and account-target fixes | Integrate new message/plan erasure, owned export and tombstone fencing before exposure |
| Notifications / global feed / challenges / subscriptions | Not a usable-group prerequisite | Broad social backlog, local inbox backend and unfinished UI | Park these dependencies. Ordinary messaging, plans and social safety stay Free |

## Recommended first complete slice

An existing signed-in member opens their Pod, chooses **Conversation**, sends a message, and posts a **Meetup** announcement with a date, time, explicit timezone and place. A second current member opens the same conversation and reads both. The author can correct or cancel the meetup. Leaving/removal ends social access. The first increment uses one Conversation destination. The full roadmap still requires topic posts/canonical replies, one basic Pod chat and canonical plan/challenge discussions; this first channel does not satisfy all of those capabilities.

Proposed bounded implementation contract:

1. One chronological private conversation per Pod. Initially load at most 20 entries, with bounded older/newer navigation that can reach retained history. Literal text only; explicit send; stable request ID and exact retry after an unknown result. Do not clear newer writing or move focus during refresh. No photos, attachments, reactions, DMs or cross-Pod feed in this slice.
2. A meetup is a typed canonical plan referenced from that conversation. Minimum fields: stable server ID (`planId`), `podId`, author participant, revision, title, `startsAt` instant, IANA `timeZone`, typed place and `scheduled`/`cancelled` status. For this increment, where means a public venue/place, a coarse private-home area, or a remote-service label. Do not collect/distribute exact private addresses or call-access links before the approved-participant logistics contract exists; Pod membership alone never grants those details. No coordinates or venue provider is required. Missing/ambiguous DST times need explicit correction rather than silent timezone conversion. Past time is not proof a game happened. Later posts/chat links and the plan's own discussion resolve this same plan ID, preserving one date/roster/discussion rather than copying them.
3. Any current member may announce a meetup. Its author edits/cancels; an active admin/owner can moderate/remove the announcement. Moderation does not appoint that admin as the plan host or grant another host's restricted logistics/attendance authority. An update requires the expected revision; an exact retried request cannot create a duplicate or overwrite a newer correction. Cancellation is visible to current members. A normal cancellation retains the announcement; author/admin content removal and account/Pod erasure redact text/place details. Use a generic removed marker where chronology needs one.
4. Retain the user's prior confirmed chat rules: new current members can read retained history; messages remain until author/admin removal or account/Pod erasure, with no automatic 30/90-day deletion. Removing one account/message must preserve others' independent contributions. Meetups are independent authored objects; erasing the author removes their details without erasing the Pod's conversation.
5. Foreground bounded refresh plus explicit Refresh must deliver another member's entry without a forced page reload. Stop requests/timers on hidden/closed/unmounted views; stale account/navigation responses cannot repaint a new screen, including after failed JSON/body waits. An old Back action's cleanup cannot unlock a newer action. Keep drafts in the owned view only; retire them after terminal access/account loss. No social prompts or sounds interrupt play, and no social work runs from gameplay handlers or while the gameplay view is foreground. An explicitly opened Conversation may refresh; an active Table elsewhere does not falsely disable that deliberate interaction.

This announcement makes no seat reservation, RSVP promise, attendance assertion or automatic membership. The unanswered host-confirmation versus automatic-RSVP policy stays unanswered and does not block this slice. Billing is not consulted for these ordinary group actions.

## Essential safety and narrow porting plan

Reuse existing Pod IDs/membership/roles and account verification. Add a social-only existing-account boundary: capture an existing account on the initial collection read, freeze that target through reads/mutations/retries, and check mapping/availability before and after service work. Do not call ordinary `account()`/`ensureAccount()` to authorize a stale social draft. Account A erased and recreated as B must never publish A's draft as B, even if B joins the same Pod.

Membership, account/Pod closure and tombstones must also fence admission and storage, including delayed writers; pre/post HTTP observations alone cannot prevent data resurrection. Store authored body/place details only in erasable records. Register discoverable author/Pod references before publication, keep bounded index/receipt records opaque, and include both message and meetup types in export and account/Pod erasure. Do not put text, private addresses or their hashes in immutable receipts, logs, URLs or room snapshots. Export only the requesting author's owned contributions; never export other members' conversation merely because the requester belongs to the Pod.

Baseline account DELETE already awaits competition erasure; retain an eraser and owned-content export even when new social navigation/writes are disabled. Capture the account being erased and retain its mapping until cleanup succeeds; the baseline `deleteAccount(providerSubject)` rereads the current mapping, so simply adding a long cleanup await before it could delete a replacement account on retry. Fence deletion to the captured account. Hook Pod cleanup after its durable tombstone and before directory references disappear; retries must finish interrupted content cleanup while preserving existing owner/name/active-game checks. Feature-off must reject social calls before profile creation/body/service work. A future release must verify compatible readers/writers/erasers and actual conditional-write/page support. This planning pass changes no storage, flags, indexes or live service.

Selective references, not approved cherry-picks:

| Reference | Reuse candidate | Dependency / exclusion |
| --- | --- | --- |
| `2b3b0098` + `433f6d9a` | `pod-social-account-authority.js`, small existing-account reads in `account-history.js`, targeted HTTP tests | Public lacks the earlier `existingAccount` method as well as availability checks. Include the explicit failure flag correction from 433f6d9a; 2b3b0098 alone swallows falsy thrown failures. Adapt lazy app/CORS/route wiring to d833; do not port story/deck handlers or overwrite ordinary competition auth |
| `e9755427` | Captured-account transport portions of `competition-ui.js` and account-request tests | Extract navigation/auth-epoch guards; do not import wall UI or global old hub |
| `2ae74d2c`, `25359c5a`, `9cd220f1` | Erasable chat records, conditional admission, owned export and bounded windows; focused chat content/index/service tests | Old shared service imports story/moment/deck modules. Review/extract a chat-and-meetup-only dependency closure onto public; no old V1-V6 migration obligation for unpublished data |
| `c0de0fa5` | Chat HTTP operations and authorization tests | Depends on extracted service, account boundary, feature config and erasure/export; routes alone are insufficient |
| `3281462d` | `client/pod-chat.mjs`, `pod-chat-view.mjs`, focused tests, selected chat CSS | Imports view module and public-identical `tournament-refresh.mjs?v=2`; requires captured request adapter. Exclude wall JS, inbox and old asset pins |
| `728dc9d1` | Phone/layout and native-route QA scenarios | Review fixtures for old wall/inbox dependencies; adapt to new public-based APIs. Historical passing totals are not new verification |

The structured meetup and its revision/cancellation/lifecycle tests are new work. Prefer a small new social service over carrying unrelated story/challenge/inbox machinery just to satisfy imports. Before the first code diff, write its actual import/storage dependency closure in the implementation task; reject unrelated dependency fan-out.

## Dependency graph and implementation assignment

```text
Public d833 accounts + current Pod membership/roles
  -> social-only captured account + erasable storage/lifecycle
     -> private conversation, bounded delivery and exact retry
        -> canonical private meetup announcement (when/where/edit/cancel)
           -> explicit public publication + report/hide controls
              -> opt-in nearby Pod / come-play discovery
                 -> public planned LGS sessions
                 -> separate expiring playing-now declarations

Canonical plan source -> later Free RSVP/attendance contract
                     -> entitled Host organizer jobs (subscription owner)
```

There is no prerequisite edge from billing, push, inbox, global feed, follows, challenges, scanner, seat reservation or automatic RSVP to the first usable group. [todo.md](todo.md) orders the local work into reviewable checkpoints; the complete user flow is the milestone.

This graph highlights the immediate adoption path. The retained full roadmap also branches from the same foundation into topic posts/canonical replies and owned sharing; full source plans/individual attendance plus contact safety feed all four challenge directions; canonical source events plus personal preferences/quiet feed the inbox and optional push. Those capabilities remain required as traced in definition-traceability.md, without becoming artificial prerequisites for this first group.

Likely implementation seams (names for new modules are provisional):

- Server: new `pod-group-service.js`, `pod-group-store.js`, `pod-group-http.js` and extracted account-authority helper; bounded tests for each. Existing `competitions.js` membership/closure and `account-history.js` existing-account methods; `app.js` HTTP/export/delete/CORS and `index.js` lazy configuration/privacy eraser integration. Audit legacy and identity/scope store paths before choosing supported adapters; do not redesign account/game history.
- Client: new conversation/view and meetup editor modules, focused tests; a surgical `competition-ui.js` entry/request adapter and chat CSS in `competition.css`. Update app/index/service-worker imports coherently only after integration; retain d833 table protocol 3, ties and update safety.
- QA: adapt chat browser/native-handler fixtures, add meetup timezone/retry/cancel and two-session membership scenarios. Preserve existing guest/seat/results/ownership tests.
- Coordination: lead sequences changes to `app.js`, `account-history.js`, `index.js`, `competition-ui.js` and asset/navigation files with the subscription owner. Neither owner rewrites the other's gates or canonical data.

Scope estimate: the full slice is several reviewed increments, not a one-file chat widget. The first local assignment should be the small social account-authority extraction plus its race tests (about 3-5 owning modules plus tests); storage/admission and lifecycle wiring follow as separate checkpoints, then a complete messaging path, then the typed meetup path. Exact size depends on storage dependency review; do not promise a release date from historical test totals. Every checkpoint leaves new social functionality disabled until integrated acceptance is met.

## Three pass/fail criteria for the first usable-group milestone

1. **Two-member phone flow:** In two independent local signed-in sessions for the same Pod, member A sends a message and creates a meetup; B sees the canonical content through foreground refresh. Reload, exact retry after lost acknowledgement, timezone rendering, correction and cancellation preserve one plan and current revision. At 320/390/430 CSS px, message composer, keyboard/IME, Back, long text/place, older history and focus remain usable. Hold/fail JSON/body waits and overlap old Back cleanup with a newer action to verify ownership. Fail for duplicates, lost newer drafts, stale repaint/unlocks or inaccessible controls. Emulation is labelled; physical-phone checks remain a separate evidence gate.
2. **Privacy and lifecycle:** Direct routes and held/delayed operations deny non-members, former members and guest seat credentials. Recreated B cannot submit captured A work. Removed author/Pod content is absent from reads, owned export and erasable storage after completed deletion, with late writes fenced; other authors' independent messages remain. No names/bodies/addresses leak through denied responses, public projections, immutable metadata or logs. Fail on any bypass, resurrection or wrong-owner export.
3. **Public-baseline preservation:** Existing Play/create/join/return, history/results, invitations, member/admin/owner actions, guest scoring, seat proof/reconnect and agreed ties retain their focused regression coverage. Instrumented life/counter changes initiate zero social requests and never await social storage. Hidden/closed conversations stop refresh, feature-off leaves guest play available, and no billing dependency enters this flow. Fail for a gameplay regression, social work on a life event, or a subscription gate on ordinary messaging/plans.

These are future implementation acceptance checks, not claims of completed behavior. The baseline evidence and current dependency-related test limitation are recorded separately.

## Nearby discovery and LGS activity after the private slice

Discovery defaults off/private. A Pod admin explicitly publishes a minimal group introduction and general area, with preview and withdrawal. Do not expose private conversation, roster, history, ratings, invitation secrets or attendance merely by making a Pod discoverable. Browsing never enrolls a player or publishes their identity. Build manual coarse-area and optional public-venue filtering first; optional GPS origin search is later and never live tracking.

A private meetup is never automatically public. A separate explicit publication references its canonical plan ID and copies only approved public fields. Public venue details must be distinct from private address/remote access details: structurally exclude private-place and remote-access fields, then require the author to review the exact public preview/text before publication. Do not promise reliable automatic detection of every address typed into arbitrary text. Later public invitations need source authorization, report/hide handling and withdrawal before exposure.

Show **Planned** separately from **Playing now**. A public planned-session announcement describes a scheduled meetup; it makes no claim about individual attendance. A player's optional public “I plan to play” declaration is separate, explicit and withdrawable; it can exist without reserving a place or settling any RSVP policy. Playing now is another explicit declaration at a public venue, with visibility choice, server timestamps, `expiresAt`, renewal and immediate withdrawal. Display freshness and expired/unconfirmed states; do not keep stale claims as active. App connections, Table lifecycle, tournament registration, a plan or someone else's RSVP never assert physical presence. Group visibility does not publish individual attendance. No live location tracking, third-party venue account or spend is needed.

## Minimal interface handoff to FFA-SUB-002

The social owner owns canonical `planId`, `podId`, revision, author/organizer authority, when/where/status, source-authorized reads/updates, and future individual RSVP/attendance contracts. A plan remains a Pod source object. An organizer job references its stable ID and expected revision; every execution resolves the current plan under a frozen existing-account target and checks source authority. Unavailable/deleted/private data stays unavailable regardless of entitlement.

Ordinary member conversation, create/read/edit/cancel meeting announcements, eventual ordinary plans/RSVPs and social safety stay **Free**. Host can add organizer jobs consuming that canonical planner. The subscription owner controls organizer-job entitlement/payment state, not source membership or a duplicate planner/RSVP store. Host expiry may stop a Host-only job; it cannot remove group access, free plans/messages, safety or player gameplay authority. Do not gate ordinary group routes/views with subscription checks or call billing from life/save/reconnect handlers.

For this first slice expose a minimal source adapter: resolve authorized plan by stable ID; return current revision/status and approved private display fields; update/cancel under source authority; report unavailable/forbidden/closed/conflict distinctly. These are proposed domain operations, not an already shipped API. No organizer job or billing implementation is included. Lead relays the contract and coordinates shared files; owners need not message one another.

## Decisions, risks and remaining uncertainty

No new product answer is required before implementing the private message/announcement slice. The role/edit policy and technical bounds above are explicit recommendations for lead review. Keep the unanswered reservation policy parked.

Before the later public slice, decide newcomer request-invite versus open joining, moderation ownership and exact presence expiry/renewal limits. Recommend retaining invite/request control until explicitly changed. These are later-slice decisions, not blockers for ordinary group conversation.

The highest risks are storage race/erasure correctness, account recreation/late navigation responses, timezone ambiguity and shared-file integration. Extract safety with race tests first; keep the client bounded; test DST; let the lead serialize shared-file changes. Native hosted conditional storage, real provider sign-in, physical keyboards/devices and deployment compatibility are unverified. Existing public “Tables now” is not complete across unloaded/multiple-server rooms and cannot be advertised as LGS presence.

This pass permits only local source inspection and new planning documents. No app edits, public/staging data writes, deploy, push, settings, spending, outreach, cleanup, background worker or recurring task was performed or requested.
