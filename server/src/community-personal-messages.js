import { capturePermission, MessagePermissions } from './community-message-permissions.js';
import { captureRequest, PodMessageRequests } from './community-pod-message-requests.js';
import { digest } from './competition-values.js';
import { createCommunityFriendships } from './community-friendships.js';
import { CommunityFriendshipStore, exact, friendId, hex } from './community-friendship-store.js';
import { captureNearbyTarget } from './community-nearby-request-values.js';
import { watchPendingRead } from './pending-read.js';
import { actorKey, messageConflict as conflict, messageError, PersonalMessageStore, preferenceKey,
  validMessage, validReceive } from './community-personal-messages-store.js';

const invalid = () => messageError('INPUT', 400);
const forbidden = () => messageError('FORBIDDEN', 403);
const validRequest = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);

// Some jobs install guards after awaiting their first reads. Finish all
// siblings before #run releases those guards, including on failure.
async function settledValues(jobs) {
  const results = await Promise.allSettled(jobs);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return results.map(result => result.value);
}

function capture(body) {
  if (exact(body, ['friendId']) && hex(body.friendId)) return { friendId: body.friendId };
  if (!exact(body, ['target', 'choiceToken']) || body.target?.kind !== 'player' || !hex(body.choiceToken)) throw invalid();
  return { target: captureNearbyTarget(body.target), choiceToken: body.choiceToken };
}

export class CommunityPersonalMessages {
  constructor(discovery, now = Date.now, competitions = null, friendships = createCommunityFriendships(discovery)) {
    this.friendships = friendships;
    this.discovery = discovery;
    this.store = discovery.history.store;
    this.repository = new PersonalMessageStore(this.store);
    this.friends = new CommunityFriendshipStore(this.store);
    this.now = now;
    this.permissions = new MessagePermissions(discovery, this.repository);
    this.requests = new PodMessageRequests(discovery, this.repository, competitions);
  }
  async #run(subject, target, watchAccess, operation) {
    if (!this.discovery.allowsSubject(subject)) throw forbidden();
    const guards = [], track = finish => guards.push(finish);
    const watch = keys => {
      track(watchPendingRead(this.store, keys));
      watchAccess?.(this.store, keys);
    };
    const { authority } = this.discovery;
    try {
      return await authority.run(subject, target, {}, async viewer => {
        if (!this.discovery.allowsPair(subject, viewer)) throw forbidden();
        watch([viewer]);
        return operation({ viewer, track, watch, watchAccess, confirm: () => authority.confirm(subject, viewer) });
      });
    } finally { if (guards.map(finish => finish()).some(Boolean)) throw conflict(); }
  }
  #resolve(viewer, id) {
    const peer = [...this.discovery.manifest.accounts].find(actor => actor !== viewer && friendId(viewer, actor) === id);
    if (!peer) throw conflict();
    return peer;
  }
  async #access(scope, peer, start, skipPermission = false) {
    const { viewer, watch, track, watchAccess } = scope;
    const { history, blocks } = this.discovery;
    watch([peer, digest(viewer + ':' + peer)]);
    track(blocks.watchBetween(viewer, peer));
    if (peer === viewer || !this.discovery.manifest.accounts.has(peer) || await history.isAccountAvailable(peer) !== true) throw conflict();
    const id = friendId(viewer, peer);
    const [a, b] = await Promise.all([blocks.matchingVersion(viewer, peer), blocks.matchingVersion(peer, viewer)]);
    // A retained history can authorize a block, never a send. Bind that
    // action to the viewer's last unblock, independent of peer preferences
    // and whether the peer blocked them. Only an own block removes it.
    const neutral = { friendId: id, displayName: 'Player ' + id.slice(0, 8), canSend: false, related: false,
      sendToken: a === null ? null : digest(['message-history-block-v1', viewer, peer, a]) };
    if (a === null || b === null) {
      if (start) throw conflict();
      return neutral;
    }
    // Guard lookup immediately, but only keep live relationship watchers for
    // an active connection. Former contacts must not observe private edits.
    const keys = new Set([digest(peer + ':' + viewer)]);
    const remember = watchAccess && ((_, values) => { for (const key of values) keys.add(key); });
    const [row, match] = await settledValues([
      this.friends.read(viewer, peer, track, remember),
      this.discovery.currentFriendMatch(viewer, peer, start?.choiceToken, track, remember),
    ]);
    if (start && (!match || match.other.listingId !== start.target.listingId || match.other.revision !== start.target.publicationRevision
      || match.other.browseAreaId !== start.target.areaId)) throw conflict();
    const accepted = row?.state === 'friends' && await this.friends.current(row) && await this.friends.retained(viewer, peer);
    const pod = !accepted && !match ? await this.requests.accepted(scope, peer) : null;
    const permission = !skipPermission && !accepted && !match && !pod ? await this.permissions.accepted(scope, peer) : null;
    if (!accepted && !match && !pod && !permission) return neutral;
    if (!permission) watchAccess?.(this.store, [...keys]);
    watch([preferenceKey(peer)]);
    const settings = await this.repository.read(peer);
    const receive = settings?.receive ?? 'matches';
    const consent = permission ?? pod?.consent ?? (accepted ? ['friend', row.revision]
      : ['mutual-v2', match.own.revision, match.other.revision, ...match.generations]);
    const sendToken = digest(['message-access-v1', viewer, peer, a, b, consent, settings?.revision ?? 0]);
    return { ...neutral, displayName: match?.other.displayName ?? pod?.displayName ?? neutral.displayName, sendToken,
      related: Boolean(consent), canSend: receive !== 'off' && (accepted || receive === 'matches' && Boolean(match || pod || permission)) };
  }

  // Recheck only peers represented in the original snapshot. These IDs are
  // server-side scope, never request data. Keep temporary guards in #run
  // without attaching more live subscriptions to the existing stream.
  async #list(subject, target, watchAccess, { captureContributors, contributors } = {}, operation) {
    const accounts = this.discovery.manifest.accounts;
    if (contributors !== undefined && (!Array.isArray(contributors) || contributors.length >= accounts.size
      || new Set(contributors).size !== contributors.length)) throw conflict();
    const peers = contributors === undefined ? accounts : [...contributors];
    return this.#run(subject, target, contributors === undefined ? watchAccess : undefined, async scope => {
      if (contributors !== undefined && peers.some(peer => peer === scope.viewer || !accounts.has(peer))) throw conflict();
      const visible = captureContributors ? [] : undefined;
      const data = await operation(scope, peers, visible);
      captureContributors?.(Object.freeze(visible));
      return data;
    });
  }

  async pending(subject, target, body) {
    if (!exact(body, ['kinds']) || !Array.isArray(body.kinds) || !body.kinds.length || body.kinds.length > 3) throw invalid();
    const kinds = [...body.kinds];
    const groups = { friends: this.friendships, requests: this.requests, permissions: this.permissions };
    if (new Set(kinds).size !== kinds.length || kinds.some(kind => typeof kind !== 'string' || !Object.hasOwn(groups, kind))) throw invalid();
    // Keep every temporary guard alive through the same final account check.
    // Pending counts are current decisions, with no read or seen state.
    return this.#run(subject, target, undefined, async scope => {
      const counts = {}, contributing = [];
      for (const kind of kinds) {
        const peers = [];
        counts[kind] = await groups[kind].incomingCount(scope, undefined, peers);
        if (counts[kind]) contributing.push({ kind, peers });
      }
      // Local guards cannot observe another worker's withdrawal. Replay
      // only originally counted pairs so new arrivals cannot mask a loss.
      for (const { kind, peers } of contributing) {
        if (await groups[kind].incomingCount(scope, peers) !== counts[kind]) throw conflict();
      }
      return { counts };
    });
  }

  async ['message-permissions'](subject, target, body, watchAccess, options) {
    if (!exact(body, [])) throw invalid();
    return this.#list(subject, target, watchAccess, options, (scope, peers, visible) => this.permissions.list(scope, peers, visible));
  }

  async ['message-permission'](subject, target, body) {
    const input = capturePermission(body);
    const result = await this.#run(subject, target, undefined, scope => {
      const peer = this.#resolve(scope.viewer, input.friendId);
      return this.permissions.change(scope, peer, input, async () => (await this.#access(scope, peer, undefined, true)).related);
    });
    if (input.action !== 'block') return result;
    const { accountId, data: { peer, blockVersion } } = result;
    const beforeWrite = () => this.#run(subject, accountId, undefined, scope =>
      this.permissions.confirmIncoming({ ...scope, writingBlock: true }, peer, input.revision));
    await this.discovery.blocks.block(accountId, peer, 'Player ' + input.friendId.slice(0, 8), blockVersion, beforeWrite);
    await this.discovery.authority.confirm(subject, accountId);
    return { accountId, data: { saved: true } };
  }

  async ['message-requests'](subject, target, body, watchAccess, options) {
    if (!exact(body, [])) throw invalid();
    return this.#list(subject, target, watchAccess, options, (scope, peers, visible) => this.requests.list(scope, peers, visible));
  }

  async ['message-request'](subject, target, body) {
    const input = captureRequest(body);
    const result = await this.#run(subject, target, undefined, scope => input.action === 'request'
      ? this.requests.start(scope, input)
      : this.requests.change(scope, this.#resolve(scope.viewer, input.friendId), input));
    if (input.action !== 'block') return result;
    const { accountId, data } = result;
    await this.discovery.blocks.block(accountId, data.peer, 'Player ' + input.friendId.slice(0, 8), data.blockVersion);
    await this.discovery.authority.confirm(subject, accountId);
    return { accountId, data: { saved: true } };
  }

  async inbox(subject, target, body, watchAccess, options) {
    const settingsOnly = exact(body, ['settingsOnly']) && body.settingsOnly === true;
    if (!settingsOnly && !exact(body, [])) throw invalid();
    return this.#list(subject, target, watchAccess, options, async (scope, peers, visible) => {
      const { viewer, watch } = scope;
      const index = await this.repository.read(viewer, watch);
      const conversations = [];
      const selected = settingsOnly ? [] : [...peers].filter(peer => peer !== viewer && index?.peers?.[actorKey(peer)]);
      // One contact can fan out to four simultaneous relationship reads.
      // Keep contributor order independent of each contact's response time.
      const width = 3;
      for (let i = 0; i < selected.length; i += width) {
        const batch = await settledValues(selected.slice(i, i + width).map(async peer => {
          const history = await this.repository.history(viewer, peer, watch);
          if (!history.length) return null;
          if (!await this.repository.retained(viewer, peer)) throw conflict();
          const { friendId, displayName } = await this.#access(scope, peer);
          return { peer, conversation: { friendId, displayName, updatedAt: history.at(-1).createdAt } };
        }));
        for (const item of batch) {
          if (!item) continue;
          visible?.push(item.peer);
          conversations.push(item.conversation);
        }
      }
      conversations.sort((a, b) => b.updatedAt - a.updatedAt || a.friendId.localeCompare(b.friendId));
      return { receive: index?.receive ?? 'matches', revision: index?.revision ?? 0, conversations };
    });
  }

  async messages(subject, target, body, watchAccess) {
    const input = capture(body);
    return this.#run(subject, target, watchAccess, async scope => {
      const { viewer, watch } = scope;
      const peer = input.target ? (await this.discovery.resolveForRequest(viewer, input.target)).accountId
        : this.#resolve(viewer, input.friendId);
      const { related, ...access } = await this.#access(scope, peer, input.target ? input : undefined);
      const messages = await this.repository.history(viewer, peer, watch);
      if (messages.length ? !await this.repository.retained(viewer, peer) : !related) throw conflict();
      return { ...access, canSend: access.canSend && messages.length < 128, messages };
    });
  }

  async receive(subject, target, body) {
    if (!exact(body, ['receive', 'revision']) || !validReceive(body.receive)
      || !Number.isSafeInteger(body.revision) || body.revision < 0) throw invalid();
    const { receive, revision } = body;
    return this.#run(subject, target, undefined, async ({ viewer, confirm }) => {
      await this.repository.receive(viewer, receive, revision, confirm);
      return { saved: true };
    });
  }

  async send(subject, target, body) {
    if (!exact(body, ['friendId', 'sendToken', 'text', 'requestId']) || !hex(body.friendId) || !hex(body.sendToken)
      || !validMessage(body.text) || !validRequest(body.requestId)) throw invalid();
    const input = structuredClone(body);
    return this.#run(subject, target, undefined, async scope => {
      const peer = this.#resolve(scope.viewer, input.friendId);
      const confirm = async () => {
        await scope.confirm();
        const current = await this.#access(scope, peer);
        if (!current.canSend || current.sendToken !== input.sendToken) throw conflict();
      };
      await confirm();
      await this.repository.register(scope.viewer, peer, confirm);
      await this.repository.append(scope.viewer, peer, input, this.now(), confirm);
      return { saved: true };
    });
  }

  async block(subject, target, body) {
    if (!exact(body, ['friendId', 'sendToken']) || !hex(body.friendId) || !hex(body.sendToken)) throw invalid();
    const { friendId: id, sendToken } = body;
    const { blocks, authority } = this.discovery;
    const { accountId, data } = await this.#run(subject, target, undefined, async scope => {
      const peer = this.#resolve(scope.viewer, id);
      const { blockVersion = 0 } = await blocks.publicVersion(scope.viewer);
      const access = await this.#access(scope, peer);
      if (access.sendToken !== sendToken || !access.related && (!(await this.repository.history(scope.viewer, peer, scope.watch)).length
        || !await this.repository.retained(scope.viewer, peer))) throw conflict();
      return { peer, blockVersion };
    });
    await blocks.block(accountId, data.peer, 'Player ' + id.slice(0, 8), data.blockVersion);
    await authority.confirm(subject, accountId);
    return { accountId, data: { blocked: true } };
  }
}
