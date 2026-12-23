import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';

// Pass a Scryfall Oracle Cards bulk JSONL gzip file. Keep only public artwork
// metadata, so private deck names are never used for third-party searches.
const lines = createInterface({ input: createReadStream(process.argv[2]).pipe(createGunzip()) });
const cards = [];
for await (const line of lines) {
  if (!line.trim()) continue;
  const card = JSON.parse(line);
  const front = card.card_faces?.[0] ?? card;
  const type = front.type_line || card.type_line || '';
  if (card.legalities?.commander !== 'legal' || !card.games.includes('paper')) continue;
  if (!(/Legendary/.test(type) && /Creature|Vehicle|Spacecraft|Background/.test(type))
      && !/can be your commander/i.test(front.oracle_text)) continue;
  const url = (card.image_uris ?? front.image_uris)?.art_crop;
  const artist = front.artist || card.artist;
  if (!artist || !url?.startsWith('https://cards.scryfall.io/art_crop/front/')) continue;
  cards.push([card.name, card.color_identity, artist, url.split('/front/')[1]]);
}
if (cards.length < 1000) throw new Error('Incomplete commander artwork data');
cards.sort(([a],[b]) => a.localeCompare(b, 'en'));
await writeFile('client/commander-art.json', '[' + cards.map(row => JSON.stringify(row)).join(',\n') + ']\n');
console.log(cards.length, 'commander art entries');
