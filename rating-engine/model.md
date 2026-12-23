# Offline rating model

This is a deterministic local research estimate for comparing decklists. A power score is neither an official bracket nor a calibrated probability. Use it alongside the separate interaction signal, coverage, and timing diagnostics. The previous offline corrected.py was the starting point. The static Freya result alone cannot distinguish two lists that have identical votes but different ways to find and cast a finishing pair.

## Inputs and reproduction

Load the local Scryfall Oracle JSONL gzip once with `cards = model.oracle(path)`. Run `sim = model.simulate(deck, cards, lines)` and then `result = model.score(base, sim)`. The deck contains 100 cards by quantity including one or two commanders marked with a boolean. The loader checks canonical names, basic commander eligibility and colors and matches Freya signals to the same list. This includes legendary Vehicles and Spacecraft with a printed power and toughness box under the [Edge of Eternities rules update](https://magic.wizards.com/en/news/announcements/edge-of-eternities-update-bulletin). The loader does not validate every format rule or partner restriction. The line index must contain screened pairs with a cards array. This layer cannot infer eligibility from arbitrary Spellbook records.

From this folder run `python -B -m unittest test_model`. This standard library implementation makes no network requests. SHA-256 of model.py at the original evaluation freeze was 35B2D3FC4F74FE60989E8DA5F74791DF8457DE208271BA97B2D43E433ABC5629.

## Scoring

Weights are design assumptions chosen before the evaluation. They give most of the scale to the five established structural signals and reserve modest bonuses for concrete deck behavior. They have not been fitted to results.

| Component | Max | Rule |
|---|---:|---|
| Freya structure | 70 | Subtract one from each of the five retained 1–5 votes, sum and multiply by 3.5. These cover game changers, mana base, tutors, win-line confidence and average mana value. |
| Acceleration | 10 | Ten times the sampled fraction with at least five available mana after the fourth land-drop opportunity. Separate run with no line spending. |
| Line access | 10 | Ten times the lesser of 1 and 2 × by5 + by8 + 0.5 × by10. Cumulative windows reward speed and frequency together. No supported pair means no access bonus. |
| Commander support | 5 | Five times the fraction of twelve supporting cards, capped at twelve. Each noncommander card counts at most once across recognized themes. |
| Closing plan | 5 | Five times the larger of combat and control evidence to avoid counting both plans fully. Combat needs both bodies or token makers (24) and team pumps, evasion or extra combats (4). Control needs repeated draw engines (5) and explicit win or group damage or life-loss effects (3). Each uses the lower of its two fractions capped at one. |

Interaction Package remains the original Freya vote in interaction. Four overlapping Oracle-text counts describe counterspells, targeted removal, sweepers and denial. None contributes directly to power. A spell can still support a commander that rewards spell casts or affect a different Freya signal. The commander themes cover tokens, sacrifice, life gain, landfall, counters, attacking and spell casting. Text matches can confuse opposing effects, activated costs and rewards. The control indicator measures a resource engine plus ways to close, without classifying every control deck. Many tribal, Voltron and alternative plans remain underrepresented.

## Setup trials and limits

The default sample uses 768 trials, fixed seeds 76041 and 76042, canonical slot order, an opening seven and one draw per turn. It takes the first usable land and greedily casts supported cards. Library searches remove a real target before shuffling. Tutor targets must match the allowed card type and cannot be in the command zone. Topdeck tutors require a later draw. Search prioritizes partners of already available pieces. Commander pieces start available and still require mana.

The mana model pays generic, colored and explicit colorless symbols and rejects unsupported costs. It recognizes ordinary typed fetch lands, four basic fetches and common tapped, check, fast, slow and shock land patterns. Selection prioritizes missing colors. It assumes life payments and a multiplayer table. It models a limited set of rocks, dorks and simple draw spells. Conditional mana, unusual land restrictions, additional costs, extra land drops, mana fixing and alternate faces are incomplete. First-face text is used. No mulligans or opponent responses are simulated.

by3, by5, by8 and by10 measure the sampled fraction reaching a supported setup by that turn. earliestSample is the earliest observation, medianTurn is absent as a number if fewer than half reach setup by turn ten. lines counts candidate pairs and modeled counts those with supported casting plans. Unsupported pairs earn zero access credit but may separately be recognized by upstream Freya. A zero from missing coverage carries no evidence of slow play. Even at 768 samples, rare lines may be missed.

Supported plans include fixed-cost permanent pairs, selected follow-up spells such as Chain of Smog with a payoff, and explicit kicker costs for Maddening Cacophony and Rite of Replication. Thassa's Oracle requires same-turn mana alongside Consultation, Leveler or Tainted Pact. Pact also requires every starting library name to be unique, including basics. This conservative check can miss a line that becomes safe later. Casting the pieces is only a setup proxy. A trigger, life change, activation, timing window, additional turn or other condition may still be required. These figures do not predict a win turn.

## Measured local cost

With the pinned local files and Python 3.13 on the development machine, one Oracle load took 1.52 seconds. The five Chaos Incarnate control lists took 17–69 milliseconds each for the model after loading, excluding Freya and I/O. This small sample gives no hosted latency or billing guarantee. Stock and removal-only scored 20.870 with seven and ten spot-removal matches respectively. The combo-only list reached setup by turn eight in 12 of 768 trials and the combo-plus-tutors list in 108. Those controls test behavior, not real-world predictive accuracy.
