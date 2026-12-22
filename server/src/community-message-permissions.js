import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { exact, friendId, hex } from './community-friendship-store.js';
import { acceptedRequestRevision, actorKey, messageConflict as conflict, messageError, preferenceKey } from './community-personal-messages-store.js';
import { isPublicPersonalPost } from './community-personal-posts.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

const invalid = () => messageError('INPUT', 400);
const limit = () => messageError('LIMIT', 409);
const closed = { state: 'closed' };
const version = value => Number.isSafeInteger(value) && value > 0;
const validPost = value => typeof value === 'string' && /^personal_post_[a-f0-9]{64}$/.test(value);
const indexPath = id => 'account-history/message-permission-refs-v1/' + id + '.json';
const pairPath = (a, b) => 'account-history/message-permissions-v1/' + digest([a, b].sort()) + '.json';
const affected = (a, b) => [indexPath(a), indexPath(b), pairPath(a, b)];
const active = row => row?.action === 'invite' || row?.action === 'accept';
const entries = row => Object.entries(row?.peers ?? {});

export function capturePermission(body) {
  const invite = body?.action === 'invite';
  if (!exact(body, ['action', 'friendId', 'requestId', invite ? 'postId' : 'revision'])
    || !hex(body.friendId) || typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(body.requestId)
    || (invite ? !validPost(body.postId) : !['accept', 'remove', 'block'].includes(body.action) || !version(body.revision))) throw invalid();
  return { ...body };
}

function index(raw) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (!exact(raw, ['state', 'generation', ...(raw?.peers ? ['peers'] : [])])
    || !['active', 'closing'].includes(raw.state) || !version(raw.generation)
    || raw.peers && !exact(raw.peers, Object.keys(raw.peers))
    || entries(raw).length > 49 || entries(raw).some(([peer, ref]) => !hex(peer) || !hex(ref))) throw messageError();
  return raw;
}
function pair(raw, a, b) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (a === b || !exact(raw, ['actor', 'action', 'revision', 'proof', 'receipt', 'starts', ...(raw?.action === 'invite' ? ['postId'] : [])])
    || ![a, b].includes(raw.actor) || !['invite', 'accept', 'remove'].includes(raw.action)
    || raw.action === 'invite' && !validPost(raw.postId) || !version(raw.revision) || !hex(raw.proof) || !hex(raw.receipt)
    || !Array.isArray(raw.starts) || !raw.starts.length || raw.starts.length > 128 || !raw.starts.every(hex)) throw messageError();
  return raw;
}

// The pair is authoritative. Register both deletion paths before the first
// invite, independently of messages, Pod membership and friendship records.
export class MessagePermissionStore {
  constructor(store) { this.store = store; }
  async pending(account) {
    const row = index(await this.store.read(indexPath(actorKey(account))));
    return !!row && row.state !== 'closed';
  }
  async index(account, watch) {
    const path = indexPath(actorKey(account));
    watch?.([account, path]);
    const row = index(await this.store.read(path));
    if (row && row.state !== 'active') throw conflict();
    return row;
  }
  async #link(a, b, ref, confirm) {
    const saved = await this.store.update(indexPath(a), raw => {
      const row = index(raw);
      if (row && row.state !== 'active') {
        if (ref) throw conflict();
        return raw;
      }
      const peers = { ...row?.peers };
      if (ref) {
        if (peers[b] === ref) return raw;
        if (Object.keys(peers).length >= 49) throw limit();
        peers[b] = ref;
      } else delete peers[b];
      return index({ state: 'active', generation: (row?.generation ?? 0) + 1,
        ...(Object.keys(peers).length ? { peers } : {}) });
    }, { beforeWrite: confirm });
    const row = index(saved);
    if (!row || row.state === 'active' && row.peers?.[b] !== ref) throw messageError();
  }
  async register(viewer, peer, confirm) {
    const a = actorKey(viewer), b = actorKey(peer);
    await this.#link(a, b, friendId(viewer, peer), confirm);
    try {
      await this.#link(b, a, friendId(peer, viewer), async () => {
        if (!(await this.index(viewer))?.peers?.[b]) throw conflict();
        await confirm();
      });
    } catch (cause) {
      const other = index(await this.store.read(indexPath(b)));
      if (other && other.state !== 'active') await this.#link(a, b);
      throw cause;
    }
  }
  async retained(viewer, peer) {
    const [left, right] = await Promise.all([this.index(viewer), this.index(peer)]);
    return left?.peers?.[actorKey(peer)] === friendId(viewer, peer) && right?.peers?.[actorKey(viewer)] === friendId(peer, viewer);
  }
  async read(a, b) { return pair(await this.store.read(pairPath(a, b)), a, b); }
  async save(viewer, peer, prior, next, confirm) {
    const a = actorKey(viewer), b = actorKey(peer);
    const saved = await updateWithInvalidation(this.store, pairPath(a, b), () => affected(a, b), raw => {
      if (isDeepStrictEqual(raw, next)) return raw;
      if (raw?.state === 'closed' || !isDeepStrictEqual(raw, prior)) throw conflict();
      return pair(next, a, b);
    }, { beforeWrite: async () => {
      if (!await this.retained(viewer, peer)) throw conflict();
      await confirm();
    } });
    if (!isDeepStrictEqual(saved, next)) throw messageError();
  }
  async export(account) {
    const a = actorKey(account), finish = watchPendingRead(this.store, [account, indexPath(a)]);
    try {
      const rows = [];
      for (const [b, ref] of entries(index(await this.store.read(indexPath(a))))) {
        const row = await this.read(a, b);
        if (row?.actor === a) rows.push({ friendId: ref, action: row.action, revision: row.revision });
        else if (row?.actor === b) {
          // Only the other participant can accept an invite. Export the
          // sender's original action without disclosing the peer's decision.
          const revision = acceptedRequestRevision(row);
          if (revision !== null) rows.push({ friendId: ref, action: 'invite', revision });
        }
      }
      return rows;
    } finally { if (finish()) throw conflict(); }
  }
  async erase(account) {
    const a = actorKey(account), location = indexPath(a);
    const row = index(await updateWithInvalidation(this.store, location, () => [location, account], raw => {
      const current = index(raw);
      return current?.state === 'active' ? { ...current, state: 'closing' } : current ?? closed;
    }));
    if (!row || row.state === 'active') throw messageError();
    for (const [b] of entries(row)) {
      const saved = await updateWithInvalidation(this.store, pairPath(a, b), () => affected(a, b), () => closed);
      if (!isDeepStrictEqual(saved, closed)) throw messageError();
      await this.#link(b, a);
    }
    if (!isDeepStrictEqual(await this.store.update(location, () => closed), closed)) throw messageError();
    return { erased: true };
  }
}

export class MessagePermissions {
  constructor(discovery, messages) {
    this.discovery = discovery;
    this.messages = messages;
    this.store = discovery.history.store;
    this.records = new MessagePermissionStore(this.store);
  }
  async #proof(scope, peer, pending) {
    const { viewer, track, watchAccess } = scope;
    const { history, blocks, manifest } = this.discovery;
    if (viewer === peer || !manifest.accounts.has(peer)) return null;
    const keys = [viewer, peer, preferenceKey(viewer), preferenceKey(peer), digest(peer + ':' + viewer)];
    // The conditional block write already fences this direction. Watching
    // our own pending write here would invalidate its permission check.
    if (!scope.writingBlock) keys.push(digest(viewer + ':' + peer));
    if (pending) keys.push(pending.postId);
    track(watchPendingRead(this.store, keys));
    if (await history.isAccountAvailable(peer) !== true) return null;
    const [a, b, own, other] = await Promise.all([blocks.matchingVersion(viewer, peer), blocks.matchingVersion(peer, viewer),
      this.messages.read(viewer), this.messages.read(peer)]);
    if (a === null || b === null || own && own.receive !== 'matches' || other && other.receive !== 'matches') return null;
    // The post proves where contact began. Once both parties consent, only
    // the permission, their settings and their block epochs govern this path.
    if (pending && !await isPublicPersonalPost(this.store, pending.actor === actorKey(viewer) ? peer : viewer, pending.postId)) return null;
    const versions = [[actorKey(viewer), a, own?.revision ?? 0], [actorKey(peer), b, other?.revision ?? 0]];
    versions.sort(([x], [y]) => x.localeCompare(y));
    return { token: digest(['explicit-message-permission-v1', versions]), observe: () => watchAccess?.(this.store, keys) };
  }
  async #current(scope, peer, row) {
    if (!active(row)) return null;
    const current = await this.#proof(scope, peer, row.action === 'invite' ? row : null);
    if (current?.token !== row.proof || !await this.records.retained(scope.viewer, peer)) return null;
    return current;
  }
  async accepted(scope, peer) {
    const a = actorKey(scope.viewer), b = actorKey(peer), key = pairPath(a, b);
    scope.track(watchPendingRead(this.store, [key]));
    const row = await this.records.read(a, b);
    if (row?.action !== 'accept') return null;
    const proof = await this.#current(scope, peer, row);
    if (!proof) return null;
    proof.observe();
    scope.watchAccess?.(this.store, [key]);
    return ['explicit-permission', row.revision, row.proof];
  }
  incomingCount(scope, peers = this.discovery.manifest.accounts, visible) { return this.#list(scope, peers, visible, true); }
  list(scope, peers = this.discovery.manifest.accounts, visible) { return this.#list(scope, peers, visible, false); }
  async #list(scope, peers, visible, incomingOnly) {
    let count = 0;
    const { viewer, watch } = scope, a = actorKey(viewer);
    const index = await this.records.index(viewer, watch);
    const permissions = [];
    for (const peer of peers) {
      const b = actorKey(peer);
      if (peer === viewer || !index?.peers?.[b]) continue;
      const row = await this.records.read(a, b);
      if (incomingOnly && (row?.action !== 'invite' || row.actor !== b)) continue;
      const proof = await this.#current(scope, peer, row);
      if (!proof) continue;
      if (incomingOnly) { visible?.push(peer); count++; continue; }
      proof.observe();
      visible?.push(peer);
      permissions.push({ friendId: friendId(viewer, peer), revision: row.revision,
        status: row.action === 'accept' ? 'accepted' : row.actor === a ? 'outgoing' : 'incoming' });
    }
    return incomingOnly ? count : { permissions };
  }
  async confirmIncoming(scope, peer, revision) {
    const a = actorKey(scope.viewer), b = actorKey(peer);
    scope.watch([pairPath(a, b)]);
    const row = await this.records.read(a, b);
    if (row?.action !== 'invite' || row.actor !== b || row.revision !== revision
      || !await this.#current(scope, peer, row)
      || !isDeepStrictEqual(row, await this.records.read(a, b))) throw conflict();
  }
  async change(scope, peer, input, alreadyRelated) {
    const { viewer, confirm } = scope, actor = actorKey(viewer);
    const { action, requestId, postId, revision } = input;
    if (action === 'block') {
      const { blockVersion = 0 } = await this.discovery.blocks.publicVersion(viewer);
      await this.confirmIncoming(scope, peer, revision);
      return { peer, blockVersion };
    }
    const prior = await this.records.read(actor, actorKey(peer));
    const receipt = digest([actor, action, requestId, postId ?? revision]);
    if (prior?.receipt === receipt) {
      if (active(prior) && !await this.#current(scope, peer, prior)) throw conflict();
      return { saved: true };
    }
    if (prior?.state === 'closed') throw conflict();
    if (action === 'invite') {
      const start = digest([actor, requestId]), starts = prior?.starts ?? [];
      if (starts.includes(start) || prior?.action === 'remove' && prior.actor !== actor
        || await this.#current(scope, peer, prior)) throw conflict();
      if (starts.length >= 128) throw limit();
      const source = { actor, postId };
      const proof = await this.#proof(scope, peer, source);
      if (!proof || await alreadyRelated()) throw conflict();
      const recheck = async () => {
        await confirm();
        if ((await this.#proof(scope, peer, source))?.token !== proof.token || await alreadyRelated()) throw conflict();
      };
      await this.records.register(viewer, peer, recheck);
      await this.records.save(viewer, peer, prior, { ...source, action, receipt, proof: proof.token,
        revision: (prior?.revision ?? 0) + 1, starts: [...starts, start] }, recheck);
    } else {
      if (!active(prior) || prior.revision !== revision || action === 'accept' && (prior.action !== 'invite' || prior.actor === actor)
        || !await this.#current(scope, peer, prior)) throw conflict();
      await this.records.save(viewer, peer, prior, { actor, action, receipt, proof: prior.proof,
        revision: revision + 1, starts: prior.starts }, async () => {
        await confirm();
        if (!await this.#current(scope, peer, prior)) throw conflict();
      });
    }
    return { saved: true };
  }
}
