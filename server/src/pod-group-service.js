import { ExistingAccountAuthority } from './existing-account-authority.js';
import { captureGroupHistory, captureGroupStage, captureGroupChange, captureGroupIdChange, captureGroupId, captureGroupScope, captureGroupRemoval } from './pod-group-store.js';

const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const statusByCode = {
  ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  COMPETITION_ACCESS: 403, IDENTITY_CLOSED: 403, COMPETITION_NOT_FOUND: 404, POD_DELETED: 404,
  GROUP_SERVICE_INPUT: 400, GROUP_SERVICE_UNAVAILABLE: 503, GROUP_RESPONSE_UNAVAILABLE: 409,
  GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_ERASED: 409,
  GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503, GROUP_CONTENT_LIMIT: 409,
  GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503, GROUP_REGISTRY_LIMIT: 409,
};
const messages = {
  400: 'Invalid group request.', 403: 'You do not have access to this Pod.',
  404: 'That Pod or group content is unavailable.',
  409: 'Group access or content changed. Reopen the group before continuing.',
  503: 'Group access is unavailable. Try again later.',
};
function safeFailure(error) {
  let code;
  try { code = error?.code; } catch { /* Dependency errors are not response data. */ }
  if (typeof code !== 'string' || !Object.hasOwn(statusByCode, code)) code = 'GROUP_SERVICE_UNAVAILABLE';
  const status = statusByCode[code];
  return Object.assign(new Error(code === 'GROUP_RESPONSE_UNAVAILABLE'
    ? 'The change may have been saved, but its content is no longer available. Check its status before retrying the original request.' : messages[status]), { status, code });
}
const invalid = () => safeFailure({ code: 'GROUP_SERVICE_INPUT' });
function fields(input, required, optional = []) {
  if (!plain(input) || required.some(key => !Object.hasOwn(input, key))
    || Object.keys(input).some(key => !required.includes(key) && !optional.includes(key))) throw invalid();
  return input;
}
const row = (entry, accountId) => ({ id: entry.id, kind: entry.kind, isMine: entry.ownerId === accountId,
  createdAt: entry.createdAt, updatedAt: entry.updatedAt, revision: entry.revision, content: structuredClone(entry.content) });

// Unused internal boundary. The caller supplies a VERIFIED provider subject.
// These are finite source observations, not an atomic permission/storage commit.
export class PodGroupService {
  constructor({ accountHistory, competitions, registry } = {}) {
    this.authority = new ExistingAccountAuthority({ accountHistory });
    if (['identity', 'readScope', 'member'].some(key => typeof competitions?.[key] !== 'function')
      || ['prepareMemberHistory', 'prepareMemberMutation', 'finalizeMemberResponse', 'resolvePublished', 'stage', 'publish', 'revise', 'readPublished'].some(key => typeof registry?.[key] !== 'function')) {
      throw new TypeError('Group service requires current Pod authority and registered content.');
    }
    this.competitions = competitions; this.registry = registry;
  }

  async #member(accountId, podId, literalOwner) {
    const identityId = await this.competitions.identity(accountId);
    // Canonical readScope can complete existing deleted-Pod directory repair.
    const scope = await this.competitions.readScope('pod', podId);
    // Scope I/O can outlive closure or replacement of the canonical identity.
    if (await this.competitions.identity(accountId) !== identityId) throw safeFailure({ code: 'COMPETITION_ACCESS' });
    this.competitions.member(scope, identityId, { admin: literalOwner !== undefined && literalOwner !== accountId });
  }

  async #run(subject, target, podId, capture, purpose, operation, format, controls = {}) {
    const observe = controls.observe ?? (current => this.#member(current, podId));
    const asFailure = error => {
      const safe = safeFailure(error);
      if (purpose === 'remove' && safe.status === 503) safe.message = 'Removal may have applied. Check the same item before retrying its removal.';
      return safe;
    };
    let accountId, result, failure, failed = false;
    try {
      const completed = await this.authority.run(subject, target, { capture }, async current => {
        accountId = current;
        await observe(current);
        let data, sourceFailure, sourceFailed = false;
        try { data = await operation(current); } catch (error) { sourceFailure = error; sourceFailed = true; }
        // Access loss supersedes both stale payloads and source errors, even falsy ones.
        await observe(current);
        if (sourceFailed) throw sourceFailure;
        return data;
      });
      result = completed.data;
    } catch (error) { failure = asFailure(error); failed = true; }
    if (accountId !== undefined) {
      try {
        // AccountHistory final observations also await. Recheck membership after them.
        await observe(accountId);
      } catch (error) {
        if (!failed || !failure.code.startsWith('ACCOUNT_')) { failure = asFailure(error); failed = true; }
      }
    }
    if (failed) throw failure;
    // Account and trailing canonical-member observations have finished. Finalize
    // the original response using metadata only; never fetch fresh payload here.
    try { result = controls.finalize
      ? await controls.finalize(accountId, result)
      : await this.registry.finalizeMemberResponse(accountId, podId, purpose, result); }
    catch (error) {
      // This handle was prepared internally from a valid public request. An
      // invalid final receipt is an unknown source outcome, not a caller error.
      const safe = asFailure(error);
      throw purpose === 'remove' && safe.status === 400 ? asFailure({ code: 'GROUP_CONTENT_STORAGE' }) : safe;
    }
    // No awaited enrichment after the final gates; raw author/scope data stays internal.
    return { targetAccountId: accountId, data: format(result, accountId) };
  }

  async #history(subject, target, input, capture) {
    fields(input, ['podId'], ['limit', 'cursor', 'direction']);
    const { podId, ...page } = input;
    const options = captureGroupHistory(podId, page);
    return this.#run(subject, target, podId, capture, 'history', accountId => this.registry.prepareMemberHistory(accountId, podId, options),
      (saved, accountId) => ({ podId, entries: saved.entries.map(entry => row(entry, accountId)), nextCursor: saved.nextCursor }));
  }
  async open(subject, input) { return this.#history(subject, undefined, input, true); }
  async history(subject, target, input) { return this.#history(subject, target, input, false); }

  async create(subject, target, input) {
    fields(input, ['podId', 'kind', 'createRequestId', 'content']);
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const { podId, kind, createRequestId, content } = input;
    const captured = captureGroupStage({ podId, kind, createRequestId, ownerId: target }, content);
    return this.#run(subject, target, podId, false, 'create', async accountId => {
      const scope = { ...captured.scope, ownerId: accountId };
      const staged = await this.registry.stage(scope, captured.content);
      await this.#member(accountId, podId);
      const published = await this.registry.publish(scope, staged.revision);
      return this.registry.prepareMemberMutation(accountId, 'create', scope, published);
    }, (saved, accountId) => ({ podId, entry: row(saved, accountId) }));
  }

  async #reviseById(subject, target, input, cancel) {
    fields(input, ['podId', 'id', 'requestId', 'expectedRevision'], cancel ? [] : ['content']);
    if (!cancel && !Object.hasOwn(input, 'content')) throw invalid();
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const { podId, id, requestId, expectedRevision } = input;
    const captured = captureGroupIdChange({ podId, id }, { requestId, expectedRevision, ...(cancel ? {} : { content: input.content }) }, cancel);
    return this.#run(subject, target, captured.podId, false, 'revise', async accountId => {
      const found = await this.registry.resolvePublished(captured.podId, captured.id);
      if (!found) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      if (found.scope.podId !== captured.podId || found.entry.id !== captured.id
        || found.scope.kind !== captured.kind || found.entry.kind !== captured.kind) throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
      if (found.scope.ownerId !== accountId || found.entry.ownerId !== accountId) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      // Cancellation derives fields from this exact revision. Never apply an older
      // snapshot to a caller's future revision; +1 only permits an exact retry,
      // whose request/revision/content proof remains owned by the point store.
      if (cancel && found.entry.revision !== captured.change.expectedRevision
        && found.entry.revision !== captured.change.expectedRevision + 1) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
      const change = { ...captured.change, ...(cancel ? { content: { ...found.entry.content, status: 'cancelled' } } : {}) };
      let operation;
      try {
        operation = captureGroupChange(found.scope, change, found.placement);
        // ID controls must not opt into the compatible raw-scope fallback.
        if (!operation.placement) throw new TypeError('ID revision requires placement evidence.');
      }
      catch { throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' }); }
      await this.#member(accountId, captured.podId);
      const revised = await this.registry.revise(operation.scope, operation.change, operation.placement);
      return this.registry.prepareMemberMutation(accountId, 'revise', operation.scope, revised);
    }, (saved, accountId) => ({ podId: captured.podId, entry: row(saved, accountId) }));
  }
  async reviseOwnById(subject, target, input) { return this.#reviseById(subject, target, input, false); }
  async cancelOwnById(subject, target, input) { return this.#reviseById(subject, target, input, true); }
  async remove(subject, target, input) {
    fields(input, ['podId', 'id']);
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const captured = captureGroupId(input);
    let literalScope;
    const observe = current => this.#member(current, captured.podId, literalScope?.ownerId);
    return this.#run(subject, target, captured.podId, false, 'remove', async accountId => {
      const found = await this.registry.resolveRemoval(captured.podId, captured.id, async value => {
        try {
          literalScope = captureGroupScope(value);
          if (literalScope.podId !== captured.podId || literalScope.kind !== captured.kind) throw new TypeError();
        } catch { throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' }); }
        await observe(accountId);
      });
      if (!found) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      let operation;
      try {
        operation = captureGroupRemoval(found.scope, found.placement);
        if (operation.scope.podId !== captured.podId || operation.scope.kind !== captured.kind || operation.placement.id !== captured.id
          || literalScope && JSON.stringify(operation.scope) !== JSON.stringify(literalScope)) throw new TypeError();
        literalScope = operation.scope;
      } catch { throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' }); }
      // Lookup can outlive account replacement. Observe the same frozen target
      // again before the final fresh author/admin gate and source dispatch.
      const completed = await this.authority.run(subject, target, { capture: false }, async current => {
        await observe(current);
        let receipt, failure, failed = false;
        try { receipt = await this.registry.removePublished(operation.scope, operation.placement); }
        catch (error) { failure = error; failed = true; }
        await observe(current);
        if (failed) throw failure;
        return this.registry.prepareMemberRemoval(current, operation.scope, operation.placement, receipt);
      });
      return completed.data;
    }, saved => ({ podId: saved.podId, id: saved.id, removed: saved.removed }), {
      observe,
      finalize: (current, handle) => this.registry.finalizeMemberRemoval(current, captured.podId, 'remove', handle),
    });
  }
  async reviseOwn(subject, target, input) {
    fields(input, ['podId', 'kind', 'createRequestId', 'requestId', 'expectedRevision', 'content']);
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const { podId, kind, createRequestId, requestId, expectedRevision, content } = input;
    const captured = captureGroupChange({ podId, kind, createRequestId, ownerId: target }, { requestId, expectedRevision, content });
    return this.#run(subject, target, podId, false, 'revise', async accountId => {
      const scope = { ...captured.scope, ownerId: accountId };
      // An uncertain create can leave a staged record. Keep its exact retry viable.
      if (!await this.registry.readPublished(scope)) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      await this.#member(accountId, podId);
      const revised = await this.registry.revise(scope, captured.change);
      return this.registry.prepareMemberMutation(accountId, 'revise', scope, revised);
    }, (saved, accountId) => ({ podId, entry: row(saved, accountId) }));
  }
}
