# Full Community goal — stores prepared, disabled

User direction: December 4, 2026, Pacific. Complete the retained Community roadmap; prepare the store framework without turning it on; subscription work follows Community completion. This supersedes the narrower Discussions-only scope as the project charter and incorporates its unfinished release/device work.

## Objective and completion

Deliver the agreed Community capabilities as an integrated, reviewed, phone-first experience. Preserve private Pods, original history, unified Discussions and replies on every post/message/meetup, gameplay authority and safe account/navigation lifecycle. Prepare a minimal tested store/organizer foundation that reuses Community identity, plans, public event references and delivery. Store features remain disabled until separately approved.

Community is complete when every required row below has implementation, integration and independent review evidence; focused authorization/privacy/erasure/export/retry/lifecycle checks pass; store-disabled behavior is proved; data-compatible recovery is ready; and separately approved staging builds pass exact revision/assets and the user's physical-phone/provider/installed-app walkthrough. Production release remains a separate approval. Unverified field checks remain open, never inferred from synthetic tests.

## Required scope and current status

| Capability | Current state / remaining work |
|---|---|
| Private Pods/accounts/roles/invites/Play/history | Existing; preserve and reuse authority. No second identity or membership system. |
| Unified Discussions and all-parent replies | Implemented. a49b9349 local composer disclosure fix reviewed/tested, not deployed. Prior staging20e5. Preserve bounded buffer and draft/focus/IME/anchor guards. |
| Owned Game story / My moment / Deck field note | Required; shelved contracts/code are references, not integrated completion. Preserve exact safe earned card and independently posted copies; no private notes or silent source refresh. |
| Canonical meetups/plans and participation | Stable plan/revision/timezone/place/edit/cancel and limited private invitation states exist. Complete host/capacity/individual confirmation, one roster/thread, and participant-only exact address/call logistics. Interest or Pod acceptance never reserves a seat. |
| Friendly challenges | Complete player→player, player→Pod, Pod→player, Pod→Pod with scoped representatives, quiet decline and restricted canonical thread. Current same-Pod meetup invitation is partial. |
| Personal Updates inbox | Durable eligible events, read/unread/Mark all, authorized target opening and return. Preserved older inbox work is reference-only. |
| Delivery preferences | Per-Pod categories, mentions, mute, quiet behavior and explicit optional push using generic payloads. Push denial must leave eligible in-app updates available. No active-game interruptions. |
| Public introductions/follows | Explicit opt-in player/Pod profiles and previewed public excerpts. Following grants no membership, roster or private-history access. |
| Nearby discovery | Coarse manual city/ZIP first; optional GPS only as search origin with later provider/precision/terms decision. No live tracking or inferred Pod location. |
| Come-play / event announcements | Explicit public projection of canonical plans for public/club/private/remote venues; preserve existing tournament authority. No duplicate registration/attendance database. |
| Planned vs playing-now | Separate explicit, expiring, withdrawable user declarations. App connection is not attendance or store presence. |
| Contact safety and moderation | Contact preferences, blocking/reporting/scoped bans and accountable moderation before public/direct-contact exposure. Blocking must not eject an active game seat. |
| Privacy and data lifecycle | Every new type integrates exact current authority, bounded reads/writes, retry fences, owned export, account/Pod erasure and safe tombstones. Preserve others' independent replies. |
| Store foundation — prepared-disabled | Minimal organization/representative and canonical venue/event reference contracts, server denial gate and derived UI capability. No real store activation during this goal. |

The retained definition is tasks/community-groups-restart-20261202/definition-traceability.md, amended by the user's unified Discussions and new store-off direction. Its old d833 implementation statuses and execution pauses are historical. D1–D7 stay settled. This charter does not import an old branch wholesale.

## Store boundary

Treat ordinary Community venue announcements separately from business/store activation. A generic venue reference does not claim a verified store account. Store ownership/representation is separate from Pod admin, following or Table-host authority.

The store gate defaults off on the server; the UI consumes that capability. Off must deny store browse/read/write/actions before store resolution, storage access or store notification production. No store directory, onboarding/claims, store publication, store following or follower alerts becomes live. Test fixture-enabled behavior with synthetic organizations only; test disabled zero-call and unrelated/revoked representative denial. Build only exercised minimal foundations, not speculative business features.

Subscription work remains paused throughout Community. No billing, tiers, pricing, paywalls, payment integration or paid entitlement changes. Future subscriptions reuse canonical Community plans/inbox and the scoped store-action boundary; do not create a second planner. Community acceptance precedes a later explicit subscription resumption. Store activation remains a separate decision even then.

## Operating boundaries

Safe local preparation/implementation proceeds in bounded specialist-owned slices under this goal; use existing contracts and tests, one accountable app writer, independent reviewers/QA and isolated codex worktrees. Each capability receives a small contract before code; ask only material unresolved product decisions when dependent work reaches them. Preserve dirty default checkout and shelved subscription work. No automatic rollout of a new candidate.

Fresh explicit approval is required for each push/deployment, live configuration or plan change, provider/account setup, real-data mutation, outreach, spending, store activation and production release. First complete the concrete candidate, focused checks, evidence and recovery packet. No automation, marketing/email delivery, new paid provider or live GPS is inferred from this goal.

## Active goal in Codex

December 5, 2026, Pacific: the existing thread objective was replaced through the native Codex Edit goal control. Saving resumed the goal. Root independently verified get_goal returns the full Community objective with status active. No unfinished work was marked complete; the broader objective carries remaining Discussions release/device tasks forward.

The earlier create_goal rejection was a limitation of that API, not a prohibition on editing the existing objective in Codex. Native UI mode was confirmed Codex. Do not repeat the earlier app misidentification or claim the expanded goal is only a document. Use the actual stored objective and this charter for ongoing work. Store activation and subscriptions remain off as above.
