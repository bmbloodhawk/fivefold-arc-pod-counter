# Optional two-card lookup for local evaluation

Credit goes to [Commander Spellbook](https://commanderspellbook.com/). The [bulk variants file](https://json.commanderspellbook.com/variants.json.gz) is a developer input. Use an existing authorized local snapshot. No runtime API calls or AI are needed. Keep source data and generated files outside the checkout. The normal card index carries no Spellbook catalog.

## Reproducing a local preview

Use fresh output names in a local directory outside this checkout. From the repository root, with Python 3 and Node available, run

```powershell
python scripts/build-spellbook-pairs.py --input ../variants.json.gz --output ../pairs.json
node scripts/prepare-spellbook-preview.mjs ../pairs.json ../local-index.mjs
```

In an isolated browser test, intercept only the local deck-match-index.mjs request and fulfill it with the temporary local-index.mjs as JavaScript. Avoid a persistent service worker. Close the test profile to return to normal behavior. Do not replace the tracked card index. Use synthetic lists and keep the outputs local.

## What a match means

The converter looks for Commander-legal, non-spoiler OK variants with two distinct named cards, one copy each, no templates and no mandatory commander placement. It keeps one example per pair. Explicit win or all-opponents-lose labels take priority, then infinite effects, then other results. The editor checks recognized names, counts distinct pairs and displays up to 20. Its source link goes to the homepage without deck information.

The snapshot omits prerequisites, mana costs to execute the line, zones and sequencing. A player may need a third enabler. A loop may generate only resources. The lookup cannot establish intent, speed, legality of a list, reliability or a win. It has no effect on matchmaking. A missing result gives no assurance a list lacks combos.

## Release hold

Review the [terms](https://commanderspellbook.com/terms/), [API guidance](https://backend.commanderspellbook.com/) and [project information](https://commanderspellbook.com/about/) before distribution. Source-code licensing alone does not establish permission to redistribute the dataset in a commercial app. Confirm rights, attribution, refresh policy and device costs first. Any approved distribution needs a separately versioned index and offline cache update. This experiment incurred no paid service costs. Real phone performance, hosting cost and accuracy against playable decks remain unmeasured.
