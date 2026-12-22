# Private deck imports in the local Community pilot

The player supplies a list they may use. Paste or type quantities and names, or load TXT or DEC files up to 16 KiB. CSV uses a separate reader with a 128 KiB input cap. Converted lists must fit the same 16 KiB limit as manual input. Changes stay in the editor until Save list. Saving a private list does not publish it.

A small [list of exact card names](../client/deck-punctuation.mjs) allows punctuation that resembles a note, link or set code. Examples include Summon: Bahamut and Circle of Protection: Red. Matching ignores case and accepts curly apostrophes. Review new exceptions when refreshing the card index. Retain previous entries so saved lists remain readable. Clients and recovery builds that reject colons may be unable to open or export these lists. Verify reader compatibility before enabling saves.

## Text export coverage

The editor offers a conversion preview for a subset of annotated text exports. These examples are synthetic.

~~~text
1x Krenko, Mob Boss (m13) 138 [Commander{top}]
1x Sol Ring (cmm) 410 [Ramp]
98x Mountain (abc) 123 [Land]
~~~

A row such as "1 Sol Ring (CMM) 410 *F*" also works. The reader strips recognized set and collector details, foil marks, supported category labels and Have color markers. Commander tags become a separate section. Check the full converted list before applying it. Unknown names can survive conversion. Name matching cannot check printing accuracy, legality or private prose that looks like a card name.

Use either Commander and Deck headings or per-card commander tags. Remove extra boards, custom categories and notes before importing. Unsupported decoration rejects the import as a whole. Cancel retains the current draft. Existing saved text is left in place until the player accepts and saves a change.

## Provider boundary

The pilot does not fetch provider links or refresh lists from third parties. Examples of export conventions appear in the [MythicHub guide](https://mythichub.com/help/importing-decklists), [tapete parsing notes](https://github-wiki-see.page/m/PoolFlamingo/tapete/wiki/Decklist-Parsing) and [MtG Proxy Printer](https://github.com/BastienPasdeloup/MtG-Proxy-Printer). These are format references only. Coverage has been tested with synthetic rows and does not certify compatibility with current provider exports.

[Archidekt terms](https://archidekt.com/terms) restrict automated requests. Permission for Moxfield integration remains unverified. Confirm permitted access, commercial use, attribution, refresh limits and private list handling before enabling a connector. Obtain owner approval before contacting providers.
