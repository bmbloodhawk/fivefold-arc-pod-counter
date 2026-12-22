import { isDeepStrictEqual } from 'node:util';
import { exact } from './community-friendship-store.js';
import { PodGroupOwnedExportService } from './pod-group-owned-export-service.js';
import { captureGroupId, captureGroupRemoval, captureGroupScope, groupIdForScope } from './pod-group-store.js';

const kinds = ['post', 'comment', 'message'];
const failure = status => Object.assign(new Error('Pod contributions unavailable.'), { status });
const invalid = () => failure(400);
const conflict = () => failure(409);

function point(input) {
  const comment = input?.kind === 'comment';
  if (!exact(input, ['kind', 'id', 'podId', 'revision', ...(comment ? ['parentId'] : [])])
    || !kinds.includes(input.kind) || !Number.isInteger(input.revision) || input.revision < 1 || input.revision > 128) throw invalid();
  const { id, podId, parentId, kind, revision } = input;
  const event = captureGroupId({ podId, id, ...(comment ? { parentId } : {}) });
  if (event.kind !== kind) throw invalid();
  return { event, revision };
}

function summary(entry) {
  const { kind, id, podId, parentId, revision, createdAt } = entry;
  const text = [...entry.content.text];
  return { kind, id, podId, ...(kind === 'comment' ? { parentId } : {}), revision, createdAt,
    text: text.slice(0, 240).join(''), truncated: text.length > 240 };
}

// The owner may have left or been removed. This path never opens the Pod,
// resolves its roster, or borrows moderator permissions.
export class CommunityPodContributions {
  constructor(discovery, groups) {
    this.discovery = discovery;
    this.groups = groups;
    this.registry = groups.registry;
    this.owned = new PodGroupOwnedExportService({ accountHistory: discovery.history, registry: this.registry });
  }

  #check(subject, target) {
    if (!this.discovery.allowsSubject(subject)) throw failure(403);
    if (!this.discovery.allowsPair(subject, target)) throw conflict();
  }

  #allowsPod(podId) {
    const scope = this.discovery.socialScope;
    return scope == null || scope.allowsPod?.(podId) === true;
  }

  async ['my-contributions'](subject, target, input) {
    this.#check(subject, target);
    if (!exact(input, ['cursor']) || input.cursor !== null && typeof input.cursor !== 'string') throw invalid();
    const { targetAccountId, data } = await this.owned.exportPage(subject, target, { limit: 6, cursor: input.cursor });
    if (targetAccountId !== target) throw conflict();
    // Preserve the export cursor even when every physical slot is filtered.
    const entries = data.entries.filter(entry => kinds.includes(entry.kind) && entry.state === undefined
      && this.#allowsPod(entry.podId)).map(summary);
    return { accountId: target, data: { entries, nextCursor: data.nextCursor } };
  }

  async ['withdraw-contribution'](subject, target, input) {
    this.#check(subject, target);
    const { event, revision } = point(input);
    const { podId, id, kind, parentId } = event;
    if (!this.#allowsPod(podId)) throw failure(403);
    const { authority } = this.discovery, registry = this.registry;
    let visible = false;
    const completed = await authority.run(subject, target, {}, async owner => {
      let literal;
      const authorize = value => {
        const scope = captureGroupScope(value);
        if (scope.ownerId !== owner || scope.kind !== kind || scope.podId !== podId
          || scope.parentId !== parentId || groupIdForScope(scope) !== id) throw conflict();
        literal = scope;
      };
      let found;
      try { found = await registry.resolveRemoval(podId, id, authorize, parentId); }
      catch (error) {
        // A mismatched parent or kind must not reveal another owner's slot.
        if (!literal && error?.code === 'GROUP_REGISTRY_STORAGE') throw conflict();
        throw error;
      }
      if (!found || !literal) throw conflict();
      const { scope, placement } = captureGroupRemoval(found.scope, found.placement);
      if (!isDeepStrictEqual(literal, scope) || placement.id !== id) throw conflict();
      // Do not publish new live events for retries of an already absent row.
      // Check before the legacy message path can write a parent certificate.
      const current = await registry.readPublished(scope);
      if (current !== null && (current.ownerId !== owner || current.id !== id || current.kind !== kind
        || current.parentId !== parentId || current.revision !== revision)) throw conflict();
      visible = current !== null;
      await authority.confirm(subject, owner);
      if (!this.#allowsPod(podId)) throw failure(403);
      // The existing conditional drain checks the revision against the
      // published body atomically. An exact retry can finish a prior drain.
      const receipt = await registry.removePublished(scope, placement, revision);
      return registry.prepareMemberRemoval(owner, scope, placement, receipt);
    });
    const saved = await registry.finalizeMemberRemoval(completed.accountId, podId, 'remove', completed.data);
    if (saved.removed !== true || saved.podId !== podId || saved.id !== id || saved.parentId !== parentId) throw failure(503);
    if (visible) this.groups.publishRemoval(event);
    return { accountId: completed.accountId, data: { removed: true } };
  }
}
