# FFA-P0-001 — agreed-tie Win counts

State: ready for review. Local work only; integration and release remain lead-owned.

- Branch: `codex/agreed-tie-win-counts-20261202`
- Worktree: `C:/Users/nibay/.codex/worktrees/fivefold-arc-agreed-tie-win-counts-20261202`
- Base: released `d833d0a507db9926343626065879ce7fbd219a30`

## Change

Pod and tournament standings use the same credited-winner rule. Existing sole winners keep their Win. A shared first-place group receives Wins only when the frozen original result is explicitly `agreed_tie`, more than two players started, and the effective top group matches the same two distinct recorded finalists. Pod eligibility remains unchanged. Timed draws, two-player ties, missing/ambiguous historical evidence and manually entered shared placements do not gain shared Wins.

Pod replay computes normalized credited winner IDs once and includes them in its duplicate fingerprint. Conflicting Win evidence for one game ID now rejects in either arrival order; equivalent/reordered evidence still deduplicates. Frozen source data and source digests are unchanged.

Only `server/src/competition-scoring.js` and `server/src/tournaments.js` change production behavior. Ratings, placement points, placement orders, tie admission, ownership, UI and protocols are unchanged.

## Checks

- Released-code reproduction: `node --test server/test/competition-scoring.test.js server/test/tournaments.test.js` — 41 tests, 34 passed, 7 failed, including both zero-Win mismatches and conflicting replay evidence (`.local/ffa-p0-001/red.log`).
- Fixed focused suites: same command — 41/41 passed. Final test-only additions explicitly cover semantic/reordered duplicate evidence (`.local/ffa-p0-001/final-scoring.log`).
- Broader scoring/integration: scoring, competition-tables/source, tournaments/flow/storage, spectator storage/HTTP and agreed-tie suites — 97/97 passed (`.local/ffa-p0-001/scoring-suites.log`).
- Full repository `npm test`: 925 server + 1,010 client tests passed (1,935 total), zero failures/skips (`.local/ffa-p0-001/full-suite.log`). No broad suite was repeated.
- Syntax checks for both changed modules and `git diff --check` passed.
- Independent read-only review: no required findings; 1,680-case roster/finalist/outcome probe passed. Audit: `.local/ffa-p0-001/review.md`.

## Integration risks and limits

Existing standings are stored projections. This change corrects an affected scope when a future confirmation/correction or existing recomputation path rebuilds it; it does not repair cached live counts merely when a page is read. Any immediate repair of existing live standings requires a separate approved plan. Older records without explicit frozen agreed-tie evidence remain uncredited rather than guessed.

No migration, push, merge, deployment, live-data change or outbound message was performed. No new phone, hosted multiplayer or provider checks were collected; the UI is unchanged. The lead owns integration, combined-candidate testing and release approval. Existing branches, worktrees and dirty default-checkout work were preserved.
