# Fivefold rating engine 2.1.0

Community sends only the normalized saved deck text and schema version to a local process. Keeping the engine outside Node isolates its memory use and lets the app keep running when the scoring code changes. Only enabled Community rehearsals can opt in. Live matchmaking and game results are unchanged.

## Updating the engine

After one Community release, schema-compatible scoring and data updates can replace just this process and its Freya child on the same host. Increment VERSION, prepare a fresh build with its own snapshots, then replace the engine on the same port. Restore the preceding build and data for rollback. No rating is displayed while the engine is offline. New fields or a schema change may require an app release.

The current integration uses loopback only. Independent hosted releases require a host that can replace the engine separately from the app. The child has a 15-second startup deadline and a 2-second scoring exchange deadline. A failed exchange triggers a background restart with backoff. If restart fails, the next attempt needs a new request. The model’s Python simulation is outside that watchdog. The host must still supervise the Python process.

## Interface

POST /v1/rate accepts schema 1 and text. The result contains schema, engine, power (0–100), interaction (1–5), modeled (supported pairs), by5 and by8 (whole percentages) and confidence (limited or partial). An unrated list returns schema and reason. Coverage describes modeled lines. It does not measure statistical confidence or predict a win. See [model notes](model.md).

Version 2.1.0 adds an optional explanation. The five structure grades are Game Changers, mana base, tutor density, win-line confidence and average mana value in order. The five point contributions are structure, acceleration, combo access, commander support and strategy. Rounding may make the displayed sum differ slightly. Disruption counts cover counterspells, spot removal, sweepers and denial. Only supported setups can become examples. The engine stores sorted card indices in memory and resolves up to three pairs for the active request. The adapter checks each name against this revision. Expanding the explanation requires no additional call. The editor derives the plain-language summary from the existing grades, supported tutor targets and sampled percentages. A rounded zero is displayed as less than 1% when the simulator covered that setup. An older engine may omit the explanation. Update the adapter and editor first when rolling forward from version 2.0.0, whose exact response contract rejected added fields.

Community verifies the owner and revision before and after the call. The worker uses a bounded memory cache of 256 digests and summaries. No new database records are created. The estimate refreshes on open and save. Editing hides the old estimate. No background scan is performed. The adapter allows two active calls and waits up to four seconds. The engine scores one request at a time.

## Reproduction

The build uses Python 3.13, Go 1.25 with cached dependencies, and [HexDek revision 34fff105](https://github.com/hexdek-labs/HexDek/tree/34fff105ce7b2af2e87f635fd3fb3aed5f434865) with its [license](HexDek-LICENSE). The Go overlay reads private lists from memory, caches the merged combo database and skips the original opening-hand study. Use absolute local paths and keep datasets outside the web root.

    python build_freya.py CHECKOUT WORKER
    python prepare.py ORACLE_JSONL_GZ SPELLBOOK_VARIANTS_GZ NEW_DATA_DIRECTORY WORKER
    python -B -m unittest
    python -B engine.py

The preparer expects the December 22 2026 Scryfall Oracle snapshot and Commander Spellbook 7.7.3 export layout. It compacts the Freya data and indexes 77 candidate pairs. Preparation needs more memory than serving. Review new data formats before refreshing.

Configure FIVEFOLD_RATING_BINARY and FIVEFOLD_RATING_DATA on the engine. Both processes use the same FIVEFOLD_RATING_PORT and FIVEFOLD_RATING_TOKEN, supplied privately at runtime. Keep the port local. No credentials belong in the client or repository.

Run node qa/deck-rating-local.mjs VARIANTS_JSON from the repository root with the running local engine and the five Chaos Incarnate fixture variants. This creates an in-memory account and checks a deck edit, cache retrieval and rejection of the old revision. The real phone, staging workload and operating cost are unverified.
