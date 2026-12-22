import { isDeepStrictEqual } from 'node:util';
import { deckNoteId } from '../../client/deck-field-note-values.mjs';
import { digest } from './competition-values.js';
import { exact, friendId, hex } from './community-friendship-store.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

const failure = (reason = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Deck sharing unavailable.'), { code: 'COMMUNITY_SOCIAL_' + reason, status });
const invalid = () => failure('INPUT', 400);
const conflict = () => failure('CONFLICT', 409);
const version = value => Number.isSafeInteger(value) && value >= 0;
const closed = { state: 'closed' };
const key = actor => digest(['deck-share-owner-v1', actor]);
const path = hash => 'account-history/private-deck-shares-v1/' + hash + '.json';
const edge = (owner, recipient) => path(owner) + '/' + recipient;
const peers = row => Object.entries(row?.peers ?? {});
const publicGrant = ({ deckId, revision, shareId }) => ({ deckId, revision, shareId });
const receipt = row => peers(row).flatMap(([, entry]) =>
  entry.grant ? [{ friendId: entry.ref, ...publicGrant(entry.grant) }] : []);
const token = (proof, generation) => digest(['deck-share-token-v1', proof, generation]);

function decode(raw) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (!exact(raw, ['state', 'revision', ...(raw?.peers ? ['peers'] : [])]) || !['active', 'closing'].includes(raw.state)
    || !version(raw.revision) || raw.revision === 0 || peers(raw).length > 49
    || raw.peers && !exact(raw.peers, Object.keys(raw.peers))) throw failure();
  for (const [hash, entry] of peers(raw)) {
    if (!hex(hash) || !exact(entry, ['ref', 'generation', ...(entry?.grant ? ['grant'] : entry?.revoked ? ['revoked'] : [])])
      || !hex(entry.ref) || !version(entry.generation) || entry.revoked && !hex(entry.revoked)) throw failure();
    const grant = entry.grant;
    if (grant && (!exact(grant, ['deckId', 'revision', 'shareId', 'proof']) || !deckNoteId(grant.deckId)
      || !version(grant.revision) || !grant.revision || !hex(grant.shareId) || !hex(grant.proof))) throw failure();
  }
  return raw;
}
function active(raw) {
  const row = decode(raw);
  if (row && row.state !== 'active') throw conflict();
  return row;
}
function record(row, next) {
  return decode({ state: 'active', revision: (row?.revision ?? 0) + 1, ...(Object.keys(next).length ? { peers: next } : {}) });
}
function capture(body) {
  const grant = body?.action === 'share';
  if (!exact(body, ['action', 'friendId', ...(grant ? ['shareToken', 'requestId', 'deckId', 'revision'] : ['shareId'])])
    || !hex(body.friendId) || !['share', 'revoke'].includes(body.action)) throw invalid();
  if (grant ? !hex(body.shareToken) || !deckNoteId(body.deckId) || !version(body.revision) || !body.revision
    || typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(body.requestId) : !hex(body.shareId)) throw invalid();
  return structuredClone(body);
}

// A grant is a reference to one immutable list revision. No text, alias,
// card names or message records are copied to the recipient or the index.
export class CommunityDeckShares {
  constructor(store, discovery, lists) {
    this.store = store;
    this.discovery = discovery;
    this.lists = lists;
  }
  async pending(account) {
    const row = decode(await this.store.read(path(key(account))));
    return !!row && row.state !== 'closed';
  }
  async export(account) {
    const location = path(key(account)), finish = watchPendingRead(this.store, [account, location]);
    try {
      const row = decode(await this.store.read(location));
      return row?.state === 'active' ? receipt(row) : [];
    } finally { if (finish()) throw conflict(); }
  }
  async #link(a, b, ref, beforeWrite) {
    const result = await updateWithInvalidation(this.store, path(a), () => ref ? [] : [path(a), edge(a, b)], raw => {
      const row = decode(raw);
      if (row && row.state !== 'active') {
        if (ref) throw conflict();
        return raw;
      }
      const byPeer = { ...row?.peers };
      if (ref) {
        if (byPeer[b]?.ref === ref) return raw;
        if (byPeer[b]) throw failure();
        if (peers(row).length >= 49) throw failure('LIMIT', 409);
        byPeer[b] = { ref, generation: 0 };
      } else delete byPeer[b];
      // Also advance an absent index to fence a held first registration.
      return record(row, byPeer);
    }, { beforeWrite });
    const row = decode(result);
    if (!row || row.state === 'active' && row.peers?.[b]?.ref !== ref) throw failure();
  }
  async erase(account) {
    const hash = key(account), location = path(hash);
    const row = decode(await updateWithInvalidation(this.store, location, () => [account, location], raw => {
      const current = decode(raw);
      return current?.state === 'active' ? { ...current, state: 'closing' } : current ?? closed;
    }));
    if (!row || row.state === 'active') throw failure();
    for (const [peer] of peers(row)) await this.#link(peer, hash);
    if (!isDeepStrictEqual(await this.store.update(location, () => closed), closed)) throw failure();
    return { erased: true };
  }
  async #run(subject, target, watchAccess, operation, verifyIncoming = false) {
    if (!this.discovery.allowsSubject(subject)) throw failure('FORBIDDEN', 403);
    const guards = [], track = finish => guards.push(finish);
    let changed = false;
    const watch = keys => {
      track(watchPendingRead(this.store, keys, () => { changed = true; }));
      watchAccess?.(this.store, keys);
    };
    const { authority } = this.discovery;
    try {
      const result = await authority.run(subject, target, {}, viewer => {
        if (!this.discovery.allowsPair(subject, viewer)) throw conflict();
        watch([viewer]);
        const confirm = async () => {
          await authority.confirm(subject, viewer);
          if (changed) throw conflict();
        };
        return operation({ viewer, watch, track, watchAccess, confirm });
      });
      // A different worker can revoke the grant or change the exact list
      // while the first snapshot loads. Confirm under the original guards
      // without adding another set of live subscriptions.
      if (verifyIncoming && result.data.incoming) {
        const current = await operation({ viewer: result.accountId, track, watch: () => {} });
        if (!isDeepStrictEqual(current, result.data)) throw conflict();
      }
      return result;
    } finally { if (guards.map(finish => finish()).some(Boolean)) throw conflict(); }
  }
  #resolve(viewer, ref) {
    const peer = [...this.discovery.manifest.accounts].find(account => account !== viewer && friendId(viewer, account) === ref);
    if (!peer) throw conflict();
    return peer;
  }
  async #match({ viewer, track, watch }, peer) {
    const { history, blocks } = this.discovery;
    track(watchPendingRead(this.store, [peer]));
    track(blocks.watchBetween(viewer, peer));
    if (await history.isAccountAvailable(peer) !== true) return null;
    const keys = [peer, digest(viewer + ':' + peer), digest(peer + ':' + viewer)];
    const match = await this.discovery.currentFriendMatch(viewer, peer, undefined, track, (_, values) => keys.push(...values));
    if (!match) return null;
    watch(keys);
    const evidence = [match.own, match.other].map((row, index) =>
      [row.listingId, row.revision, match.generations[index], match.versions[index]]);
    const proof = (sender, recipient, a, b) => digest(['deck-share-match-v1', sender, recipient, evidence[a], evidence[b]]);
    return { outgoing: proof(viewer, peer, 0, 1), incoming: proof(peer, viewer, 1, 0) };
  }
  async #read(hash) { return active(await this.store.read(path(hash))); }

  async ['shared-decks'](subject, target, body, watchAccess) {
    if (!exact(body, [])) throw invalid();
    return this.#run(subject, target, watchAccess, async ({ viewer, watch }) => {
      const hash = key(viewer);
      watch([path(hash)]);
      return { shares: receipt(await this.#read(hash)) };
    });
  }
  async ['deck-shares'](subject, target, body, watchAccess, { rechecking = false } = {}) {
    if (!exact(body, ['friendId']) || !hex(body.friendId)) throw invalid();
    const id = body.friendId;
    return this.#run(subject, target, watchAccess, async scope => {
      const peer = this.#resolve(scope.viewer, id), a = key(scope.viewer), b = key(peer);
      scope.watch([edge(a, b)]);
      const own = (await this.#read(a))?.peers?.[b];
      if (own && own.ref !== id) throw failure();
      const match = await this.#match(scope, peer);
      let incoming = null;
      if (match) {
        scope.watch([edge(b, a)]);
        const entry = (await this.#read(b))?.peers?.[a];
        const grant = entry?.grant;
        if (own && grant?.proof === match.incoming && entry.ref === friendId(peer, scope.viewer)) {
          const text = await this.lists.shareSource(peer, grant.deckId, grant.revision, scope.track, scope.watchAccess);
          if (text) incoming = { shareId: grant.shareId, text };
        }
      }
      return { friendId: id, canShare: !!match, shareToken: match ? token(match.outgoing, own?.generation ?? 0) : null,
        outgoing: own?.grant ? publicGrant(own.grant) : null, incoming };
    }, !rechecking);
  }

  async #register(viewer, peer, confirm) {
    const a = key(viewer), b = key(peer);
    await this.#link(a, b, friendId(viewer, peer), confirm);
    try {
      await this.#link(b, a, friendId(peer, viewer), async () => {
        if (!(await this.#read(a))?.peers?.[b]) throw conflict();
        await confirm();
      });
    } catch (error) {
      const other = decode(await this.store.read(path(b)));
      if (other && other.state !== 'active') await this.#link(a, b);
      throw error;
    }
  }
  async #revoke(scope, { friendId: ref, shareId }) {
    const a = key(scope.viewer), location = path(a);
    const match = peers(await this.#read(a)).find(([, entry]) => entry.ref === ref);
    if (!match) throw conflict();
    const [b] = match;
    // Revocation deliberately requires neither a current match nor the
    // recipient's presence in the current pilot roster.
    const saved = await updateWithInvalidation(this.store, location, () => [location, edge(a, b)], raw => {
      const row = active(raw), current = row?.peers?.[b];
      if (current?.ref !== ref) throw conflict();
      if (current.revoked === shareId) return raw;
      if (current.grant?.shareId !== shareId) throw conflict();
      const next = { ref, generation: current.generation + 1, revoked: shareId };
      return record(row, { ...row.peers, [b]: next });
    }, { beforeWrite: scope.confirm });
    if (active(saved)?.peers?.[b]?.revoked !== shareId) throw failure();
    return { saved: true };
  }
  async ['share-deck'](subject, target, body) {
    const input = capture(body);
    return this.#run(subject, target, undefined, async scope => {
      if (input.action === 'revoke') return this.#revoke(scope, input);
      const { friendId: ref, deckId, revision, shareToken, requestId } = input;
      const { viewer } = scope, peer = this.#resolve(viewer, ref);
      const a = key(viewer), b = key(peer), location = path(a);
      const match = await this.#match(scope, peer);
      if (!match) throw conflict();
      const shareId = digest(['deck-share-v1', viewer, peer, deckId, revision, shareToken, requestId]);
      const grant = { deckId, revision, shareId, proof: match.outgoing };
      const confirm = async () => {
        if ((await this.#match(scope, peer))?.outgoing !== match.outgoing
          || !await this.lists.shareSource(viewer, deckId, revision, scope.track, (_, keys) => scope.watch(keys))) throw conflict();
        await scope.confirm();
      };
      await confirm();
      await this.#register(viewer, peer, confirm);
      const result = await updateWithInvalidation(this.store, location, () => [location, edge(a, b)], raw => {
        const row = active(raw), current = row?.peers?.[b];
        if (current?.ref !== ref) throw conflict();
        if (isDeepStrictEqual(current.grant, grant)) return raw;
        if (current.grant || token(match.outgoing, current.generation) !== shareToken) throw conflict();
        const next = { ref, generation: current.generation + 1, grant };
        return record(row, { ...row.peers, [b]: next });
      }, { beforeWrite: async () => {
        if ((await this.#read(b))?.peers?.[a]?.ref !== friendId(peer, viewer)) throw conflict();
        await confirm();
      } });
      if (!isDeepStrictEqual(active(result)?.peers?.[b]?.grant, grant)) throw failure();
      await confirm();
      return { saved: true };
    });
  }
}
