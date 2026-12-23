import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { cleanText } from './competition-values.js';
import { beginReadInvalidation, watchPendingRead } from './pending-read.js';

const limit = 64;
export const blockVersionFields = input => Object.hasOwn(input ?? {}, 'blockVersion')
  && Number.isSafeInteger(input.blockVersion) && input.blockVersion >= 0 ? ['blockVersion'] : [];
const accountId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const isMeetupBlockId = value => typeof value === 'string' && /^block_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const plain = value => value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const failure = (code, status) => Object.assign(new Error('Meetup invitation settings are unavailable.'), { code, status });
const corrupt = () => failure('GROUP_CONTENT_STORAGE', 503);
const closed = () => failure('ACCOUNT_TARGET_CHANGED', 409);
const terminal = { state: 'closed' };

function path(owner) {
  if (!accountId(owner)) throw corrupt();
  return 'account-history/meetup-invitation-blocks/' + owner + '.json';
}

function key(owner, organizer) {
  if (!accountId(organizer) || owner === organizer) throw corrupt();
  return createHash('sha256').update(owner + ':' + organizer).digest('hex');
}

function decode(value) {
  if (value === null) return { state: 'active' };
  if (isDeepStrictEqual(value, terminal)) return terminal;
  if (!plain(value) || value.state !== 'active' || Object.keys(value).some(field => !['state', 'blocks', 'matchingVersions', ...blockVersionFields(value)].includes(field))) throw corrupt();
  if (Object.hasOwn(value, 'matchingVersions')) {
    const marks = value.matchingVersions;
    if (!plain(marks) || !Number.isSafeInteger(marks.base) || marks.base < 0 || !(marks.base < value.blockVersion)
      || Object.keys(marks).length > limit + 1 || !Object.values(marks).includes(value.blockVersion)
      || Object.entries(marks).some(([id, n]) => id !== 'base' && (!hex(id) || !Number.isSafeInteger(n)
        || n <= marks.base || n > value.blockVersion))) throw corrupt();
  }
  if (!Object.hasOwn(value, 'blocks')) return value;
  if (!plain(value.blocks) || Object.keys(value.blocks).length > limit) throw corrupt();
  const ids = new Set();
  for (const [id, block] of Object.entries(value.blocks)) {
    if (!hex(id) || !plain(block) || Object.keys(block).length !== 2 || !isMeetupBlockId(block.id)
      || ids.has(block.id) || typeof block.label !== 'string' || cleanText(block.label, 'Organizer name') !== block.label) throw corrupt();
    ids.add(block.id);
  }
  return value;
}

// Nearby and Pod services share the account store, but not the same service instance.
const blockListeners = new WeakMap();
export class MeetupInvitationBlocks {
  constructor(store, { podPolicyWritesEnabled = true } = {}) {
    this.store = store;
    this.podPolicyWritesEnabled = podPolicyWritesEnabled === true;
  }

  onBlock(listener) {
    let listeners = blockListeners.get(this.store);
    if (!listeners) blockListeners.set(this.store, listeners = new Set());
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async #read(owner) {
    try { return decode(await this.store.read(path(owner))); }
    catch { throw corrupt(); }
  }

  async #update(owner, change, beforeWrite) {
    let expected;
    const result = await this.store.update(path(owner), raw => {
      const current = decode(raw);
      expected = change(current);
      return expected === current ? raw : expected;
    }, beforeWrite ? { beforeWrite } : undefined);
    if (expected === undefined || !isDeepStrictEqual(decode(result), expected)) throw corrupt();
    return expected;
  }

  // Public links pin the viewer’s last unblock. A delayed retry must not
  // restore a block the viewer has since removed on another device.
  async publicVersion(owner) {
    const value = await this.#read(owner);
    if (value.state === 'closed') throw closed();
    return value.blockVersion ? { blockVersion: value.blockVersion } : {};
  }

  async list(owner) {
    const value = await this.#read(owner);
    if (value.state === 'closed') throw closed();
    return Object.values(value.blocks ?? {});
  }

  async between(a, b) {
    return a !== b && (await this.blocks(a, b) || await this.blocks(b, a));
  }
  // One page, one viewer read. Callers arm all pair guards before starting
  // the batch. A later page must observe fresh state even for the same viewer.
  async blockedAmong(viewer, peers) {
    const [own, ...reverse] = await Promise.all([this.#read(viewer), ...peers.map(peer => this.blocks(peer, viewer))]);
    return peers.filter((peer, i) => reverse[i] || own.state === 'closed' || Object.hasOwn(own.blocks ?? {}, key(viewer, peer)));
  }

  // Callers guard every distinct pair before this read. Keep the decoded
  // accounts local to this batch so subsequent requests see block changes.
  async blockedPairs(pairs) {
    if (!Array.isArray(pairs)) throw corrupt();
    const accounts = new Map();
    const captured = Array.from(pairs, pair => {
      if (!Array.isArray(pair) || pair.length !== 2 || !accountId(pair[0]) || !accountId(pair[1])) throw corrupt();
      const [a, b] = pair;
      accounts.set(a, null);
      accounts.set(b, null);
      return [a, b];
    });
    await Promise.all([...accounts.keys()].map(async owner => accounts.set(owner, await this.#read(owner))));
    const blocked = (a, b) => {
      const row = accounts.get(a);
      return row.state === 'closed' || Object.hasOwn(row.blocks ?? {}, key(a, b));
    };
    return captured.map(([a, b]) => a !== b && (blocked(a, b) || blocked(b, a)));
  }

  watchBetween(a, b) {
    return watchPendingRead(this.store, [key(a, b), key(b, a)]);
  }
  // Use the same read for contact permission and the last unblock of this
  // pair. Older rows have only a global version, which remains their baseline.
  async matchingVersion(owner, organizer) {
    const id = key(owner, organizer), value = await this.#read(owner);
    if (value.state === 'closed' || Object.hasOwn(value.blocks ?? {}, id)) return null;
    return value.matchingVersions?.[id] ?? value.matchingVersions?.base ?? value.blockVersion ?? 0;
  }

  async blocks(owner, organizer) {
    const id = key(owner, organizer), value = await this.#read(owner);
    return value.state === 'closed' || Object.hasOwn(value.blocks ?? {}, id);
  }

  async block(owner, organizer, organizerAlias, expectedVersion, beforeWrite) {
    const id = key(owner, organizer), block = { id: 'block_' + randomUUID(), label: cleanText(organizerAlias, 'Organizer name') };
    let finish;
    const saved = await this.#update(owner, value => {
      if (value.state === 'closed') throw closed();
      const blocks = value.blocks ?? {};
      if (Object.hasOwn(blocks, id)) return value;
      if (expectedVersion !== undefined && (value.blockVersion ?? 0) !== expectedVersion) {
        throw failure('GROUP_CONTENT_CONFLICT', 409);
      }
      if (Object.keys(blocks).length >= limit) throw failure('GROUP_CONTENT_LIMIT', 409);
      finish ??= beginReadInvalidation(this.store, id);
      return { ...value, blocks: { ...blocks, [id]: block } };
    }, beforeWrite).finally(() => finish?.());
    // A retry of a confirmed block must not repeatedly close the other player's streams.
    if (saved.blocks[id].id === block.id) {
      for (const listener of blockListeners.get(this.store) ?? []) listener(owner, organizer);
    }
  }

  async unblock(owner, blockId) {
    const value = await this.#update(owner, current => {
      if (current.state === 'closed') throw closed();
      const blocks = { ...current.blocks };
      const selected = Object.keys(blocks).find(key => blocks[key].id === blockId);
      if (!selected) return current;
      delete blocks[selected];
      // The block may have originated in Nearby or on a previous build.
      // Even when the last entry goes away, retain the new version.
      const version = current.blockVersion ?? 0;
      if (version === Number.MAX_SAFE_INTEGER) throw corrupt();
      const next = { state: 'active', blockVersion: version + 1, ...(Object.keys(blocks).length ? { blocks } : {}) };
      // A global generation safely retires earlier consent on legacy records.
      // Existing pair generations must keep advancing through a pilot pause.
      if (!this.podPolicyWritesEnabled && !current.matchingVersions) return next;
      // Only opaque pair keys are retained, never the labels or block IDs.
      // At capacity, advance the baseline for everyone instead of evicting a
      // marker into an older baseline that could revive pre-block consent.
      const marks = { ...(current.matchingVersions ?? { base: version }), [selected]: version + 1 };
      return { ...next,
        ...(Object.keys(marks).length <= limit + 1 ? { matchingVersions: marks } : {}) };
    });
    return Object.values(value.blocks ?? {});
  }

  async erase(owner) {
    // Overwrite the same record used for conditional writes. A delayed writer
    // can observe the tombstone but can never recreate the owner's list.
    const saved = await this.store.update(path(owner), () => terminal);
    if (!isDeepStrictEqual(saved, terminal)) throw corrupt();
  }
}
