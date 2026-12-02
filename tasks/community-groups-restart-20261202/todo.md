# FFA-SOCIAL-001 bounded handoff and next assignments

Tracker for the new public-baseline restart. Preserve `tasks/pod-community-v1` and `spec/` in the old worktree read-only; this does not resume their full-goal loop. Requirements and the three milestone pass/fail criteria live in [plan.md](plan.md).

## This planning pass

- [x] Verify nominated baseline/tree equality, branch divergence and preserved WIP.
- [x] Map public / shelved-only / missing capability and reconcile pause/reset authority.
- [x] Recommend one private group conversation plus meeting announcement.
- [x] Identify reviewed reference commits, dependency risks, likely owning files and Free/Host seam.
- [x] Freshly read the approved proposal and reconcile the full retained definition, seven settled decisions and genuine conflicts in definition-traceability.md.
- [x] Independently review the new documents and record limitations.
- [x] Verify docs-only diff and preserved references; save a local documentation commit.

## Next local code assignments — lead assigns; not started here

### 1. Extract minimal social authority and lifecycle in three checkpoints

First document the actual imports/store adapters and discard unrelated dependency fan-out from the proposal. Then sequence three bounded checkpoints, each reviewed before the next:

- **1a, recommended next code assignment:** extract frozen existing-account authority, the two account-history reads and focused race tests; about 3-5 owning modules plus tests. Include the primitive-failure correction. No exposed chat or meetup yet.
- **1b:** implement minimal erasable message/plan records, current-member admission, exact retry, bounded pages and tombstones. Review the actual store import closure before coding; keep story/inbox/challenge types out.
- **1c:** wire owned export and resumable account/Pod erasure, including captured deletion target and feature-off privacy access. Preserve existing owner/name/active-game checks. No content exposure until these safeguards pass.

Pass: old-A/recreated-B, removed member, late writer, retry and erasure races fail closed; default-off does not create accounts or affect gameplay. Verify narrow unit/HTTP tests with required existing dependencies installed locally. No live storage writes or schema cutover.

### 2. Complete one private member-message flow

Add one Conversation entry, captured request adapter and bounded plain-text history/send/removal with foreground refresh. Use the reviewed chat files as references; no wall/inbox/story imports. Keep public Play/history/member controls intact.

Pass: two current members communicate; exact retries do not duplicate; older retained history remains reachable; account/navigation loss retires owned drafts and requests. Verify server/client focused tests, two-session native-handler browser flow, phone widths, IME/focus and stopped refresh. Keep the new flow disabled outside local testing.

### 3. Add canonical private meetup announcement

Add typed plan ID/revision, date/time/explicit timezone/place, correction and cancellation in the same conversation. Limit place to a public venue, coarse private-home area or remote-service label; exact private logistics wait for approved-participant authorization. Reuse the authority/lifecycle; no seat/RSVP/billing dependency. Budget 3-5 owning modules plus tests, splitting editor and server checkpoint when needed.

Pass: second member reads the same when/where/revision; retries and concurrent correction cannot duplicate/overwrite; DST is explicit. Normal cancellation retains the announcement marked cancelled; content removal/erasure redacts details. Verify the three complete milestone criteria in plan.md, including agreed-tie and zero-social-traffic gameplay checks.

## Milestone checkpoint

- [ ] Independent implementation review and relevant regressions pass.
- [ ] Label local/emulated evidence and outstanding physical-device/provider checks honestly.
- [ ] Provide a concrete local result to the lead for the next authorized phone/staging step.

Nearby discovery, public invitations, LGS presence and Host organizer jobs each require a later bounded assignment and the interfaces in plan.md. No publishing or deployment approval is implied by this task list.
