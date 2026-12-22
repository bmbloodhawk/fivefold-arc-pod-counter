import { digest } from './competition-values.js';
import { exact, friendId, hex } from './community-friendship-store.js';
import { resolveMessageMembership } from './community-message-membership.js';
import { actorKey, messageConflict as conflict, messageError, preferenceKey, requestListKey } from './community-personal-messages-store.js';
import { watchPendingRead } from './pending-read.js';

const invalid = () => messageError('INPUT', 400);
const positive = n => Number.isSafeInteger(n) && n > 0;
const status = (row, owner) => row.state === 'accepted' ? 'accepted' : row.from === owner ? 'outgoing' : 'incoming';
const moves = {
  incoming: { accept: 'accepted', decline: 'declined' },
  outgoing: { cancel: 'cancelled' },
  accepted: { disconnect: 'disconnected' },
};

export function captureRequest(body) {
  if (typeof body?.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(body.requestId)) throw invalid();
  if (body.action === 'request') {
    if (!exact(body, ['action', 'podId', 'memberId', 'version', 'requestId']) || !positive(body.version)
      || typeof body.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,96}$/.test(body.podId)
      || typeof body.memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(body.memberId)) throw invalid();
  } else if (!exact(body, ['action', 'friendId', 'revision', 'requestId']) || !hex(body.friendId) || !positive(body.revision)
    || !['accept', 'decline', 'cancel', 'disconnect', 'block'].includes(body.action)) throw invalid();
  return { ...body };
}

export class PodMessageRequests {
  constructor(discovery, repository, competitions) {
    this.discovery = discovery;
    this.repository = repository;
    this.competitions = competitions;
    this.store = discovery.history.store;
  }
  async #witness(scope, target, expected) {
    const { viewer, track, watchAccess } = scope;
    const observers = [];
    const member = await resolveMessageMembership(this.discovery, this.competitions, {
      viewer, track, watchAccess: (store, keys) => observers.push([store, keys]),
    }, target);
    if (!member || expected && member.peer !== expected) return null;
    const { peer } = member;
    const keys = [digest(viewer + ':' + peer), digest(peer + ':' + viewer), preferenceKey(viewer), preferenceKey(peer)];
    track(watchPendingRead(this.store, keys));
    const { blocks } = this.discovery;
    const [a, b, own, other] = await Promise.all([blocks.matchingVersion(viewer, peer), blocks.matchingVersion(peer, viewer),
      this.repository.read(viewer), this.repository.read(peer)]);
    if (a === null || b === null || [own, other].some(row => row && row.receive !== 'matches')) return null;
    const versions = [[actorKey(viewer), a, own?.revision ?? 0], [actorKey(peer), b, other?.revision ?? 0]];
    versions.sort(([x], [y]) => x.localeCompare(y));
    const token = digest(['pod-message-consent-v1', member.token, versions]);
    return { ...member, token, observe: () => {
      watchAccess?.(this.store, keys);
      for (const [store, keys] of observers) watchAccess?.(store, keys);
    } };
  }
  async #current(scope, peer, row) {
    if (!row || row.state === 'closed') return null;
    const memberId = row.from === actorKey(scope.viewer) ? row.recipientSeat : row.senderSeat;
    const member = await this.#witness(scope, { podId: row.podId, memberId }, peer);
    if (member?.token !== row.token || !await this.repository.retained(scope.viewer, peer)) return null;
    return member;
  }
  async accepted(scope, peer) {
    if (!this.competitions) return null;
    const row = await this.repository.request(actorKey(scope.viewer), actorKey(peer),
      keys => scope.track(watchPendingRead(this.store, keys)));
    if (row?.state !== 'accepted') return null;
    const current = await this.#current(scope, peer, row);
    if (!current) return null;
    current.observe();
    const confirmed = await this.repository.request(actorKey(scope.viewer), actorKey(peer), scope.watch);
    if (confirmed?.revision !== row.revision) throw conflict();
    return { displayName: current.displayName, consent: ['pod', row.token, row.revision] };
  }
  incomingCount(scope, peers = this.discovery.manifest.accounts, visible) { return this.#list(scope, peers, visible, true); }
  list(scope, peers = this.discovery.manifest.accounts, visible) { return this.#list(scope, peers, visible, false); }
  async #list(scope, peers, visible, incomingOnly) {
    let count = 0;
    const { viewer, watch } = scope, owner = actorKey(viewer);
    watch([requestListKey(owner)]);
    const index = await this.repository.read(viewer);
    const requests = [];
    for (const peer of peers) {
      if (peer === viewer || !index?.peers?.[actorKey(peer)]) continue;
      const row = await this.repository.request(owner, actorKey(peer));
      if (!['pending', 'accepted'].includes(row?.state)) continue;
      if (incomingOnly && (row.state !== 'pending' || row.from === owner)) continue;
      const member = await this.#current(scope, peer, row);
      if (!member) continue;
      if (incomingOnly) { visible?.push(peer); count++; continue; }
      member.observe();
      visible?.push(peer);
      requests.push({ friendId: friendId(viewer, peer), displayName: member.displayName, podName: member.podName,
        status: status(row, owner), revision: row.revision });
    }
    return incomingOnly ? count : { requests };
  }
  async start(scope, input) {
    const { viewer, confirm } = scope, from = actorKey(viewer);
    const proof = await this.#witness(scope, input);
    if (!proof || proof.version !== input.version) throw conflict();
    const { peer, token, viewerMemberId: senderSeat } = proof;
    const to = actorKey(peer), prior = await this.repository.request(from, to);
    const start = digest([from, input.requestId]), receipt = digest([start, input.podId, input.memberId, input.version, token]);
    if (prior?.receipt === receipt && prior.state === 'pending') return { saved: true };
    if (prior?.state === 'closed' || prior?.starts.includes(start)
      || prior?.state === 'declined' && prior.from === from
      || prior?.state === 'disconnected' && prior.actor !== from
      || ['pending', 'accepted'].includes(prior?.state) && await this.#current(scope, peer, prior)) throw conflict();
    if (prior?.starts.length >= 128) throw messageError('LIMIT', 409);
    const recheck = async () => {
      const current = await this.#witness(scope, input, peer);
      if (current?.token !== token || current.version !== input.version) throw conflict();
      await confirm();
    };
    await this.repository.register(viewer, peer, recheck);
    const next = { state: 'pending', from, to, revision: (prior?.revision ?? 0) + 1, actor: from, action: 'request',
      podId: input.podId, senderSeat, recipientSeat: input.memberId, token, receipt, starts: [...prior?.starts ?? [], start] };
    await this.repository.changeRequest(viewer, peer, prior, next, recheck);
    return { saved: true };
  }
  async change(scope, peer, { action, revision, requestId }) {
    const { viewer, confirm } = scope, actor = actorKey(viewer);
    const row = await this.repository.request(actor, actorKey(peer));
    if (!await this.#current(scope, peer, row)) throw conflict();
    const receipt = digest([actor, action, revision, requestId, row.token]);
    if (row.receipt === receipt) return { saved: true };
    if (!['pending', 'accepted'].includes(row.state) || row.revision !== revision) throw conflict();
    if (action === 'block') {
      const { blockVersion = 0 } = await this.discovery.blocks.publicVersion(viewer);
      await confirm();
      return { peer, blockVersion };
    }
    const state = moves[status(row, actor)][action];
    if (!state) throw conflict();
    await this.repository.changeRequest(viewer, peer, row, { ...row, state, revision: revision + 1, action, actor, receipt }, async () => {
      if (!await this.#current(scope, peer, row)) throw conflict();
      await confirm();
    });
    return { saved: true };
  }
}
