import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const requestKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const podKey = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const text = (value, bytes, multiline = false) => typeof value === 'string' && value.trim().length > 0
  && Buffer.byteLength(value, 'utf8') <= bytes && !(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value);
class GroupError extends Error {
  constructor(code, status, message) { super(message); this.code = `GROUP_CONTENT_${code}`; this.status = status; }
}
const invalid = () => new GroupError('INPUT', 400, 'Invalid group content input.');
const conflict = () => new GroupError('CONFLICT', 409, 'That group content operation conflicts with the saved revision.');
const erased = () => new GroupError('ERASED', 409, 'That group content was removed.');
const unavailable = () => new GroupError('UNAVAILABLE', 404, 'That group content is unavailable.');
const corrupt = () => new GroupError('STORAGE', 503, 'Group content could not be saved or read safely.');
const full = () => new GroupError('LIMIT', 409, 'That group content reached its revision storage limit.');
const io = async operation => { try { return await operation(); } catch (error) { throw error instanceof GroupError ? error : corrupt(); } };
const tombstone = () => ({ schemaVersion: 1, state: 'erased' });

function checkedScope(input) {
  if (!exact(input, ['podId', 'ownerId', 'createRequestId', 'kind'])) throw invalid();
  const { podId, ownerId, createRequestId, kind } = input;
  if (!podKey(podId) || typeof ownerId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(ownerId)
    || !requestKey(createRequestId) || !['message', 'meetup'].includes(kind)) throw invalid();
  return { podId, ownerId, createRequestId, kind };
}
const idFor = scope => `${scope.kind === 'meetup' ? 'plan' : 'message'}_${hash(scope)}`;
const root = podId => `pod-group-v1/${podId}`;
const locatorPath = scope => `${root(scope.podId)}/locators/${idFor(scope)}.json`;
const bodyPath = (podId, key) => `${root(podId)}/entries/${key}.json`;
function parsedKey(key) {
  const match = typeof key === 'string' && /^i_(\d{16})_((?:message|plan)_[a-f0-9]{64})$/.exec(key);
  return match && time(Number(match[1])) ? { createdAt: Number(match[1]), id: match[2] } : null;
}
function placement(value, expectedId) {
  if (!exact(value, ['schemaVersion', 'state', 'key']) || value.schemaVersion !== 1
    || !['open', 'erased'].includes(value.state)) throw corrupt();
  if (value.state === 'erased' && value.key === '') return { schemaVersion: 1, state: value.state, key: value.key };
  if (parsedKey(value.key)?.id !== expectedId) throw corrupt();
  return { schemaVersion: 1, state: value.state, key: value.key };
}
function content(kind, input) {
  if (kind === 'message') {
    if (!exact(input, ['text'])) throw invalid();
    const { text: body } = input;
    if (!text(body, 8192, true)) throw invalid();
    return { text: body };
  }
  if (!exact(input, ['title', 'startsAt', 'timeZone', 'place', 'status'])) throw invalid();
  const { title, startsAt, timeZone, place, status } = input;
  if (!text(title, 160) || !time(startsAt) || !text(timeZone, 100) || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(timeZone) || !exact(place, ['kind', 'label'])
    || !['public-venue', 'private-area', 'remote'].includes(place.kind) || !text(place.label, 320)
    || !['scheduled', 'cancelled'].includes(status)) throw invalid();
  try { new Intl.DateTimeFormat('en', { timeZone }); } catch { throw invalid(); }
  return { title, startsAt, timeZone, place: { kind: place.kind, label: place.label }, status };
}
function record(raw, podId, key) {
  if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'erased') return tombstone();
  const fields = ['schemaVersion', 'state', 'id', 'ownerId', 'createRequestId', 'kind', 'createdAt', 'updatedAt', 'revision', 'lastRequestId', 'requests', 'content', 'bodyDigest'];
  if (!exact(raw, fields) || raw.schemaVersion !== 1 || !['staged', 'published'].includes(raw.state)) throw corrupt();
  try {
    const scope = checkedScope({ podId, ownerId: raw.ownerId, createRequestId: raw.createRequestId, kind: raw.kind });
    const ordered = parsedKey(key);
    if (!ordered || raw.id !== idFor(scope) || ordered.id !== raw.id || ordered.createdAt !== raw.createdAt
      || !time(raw.updatedAt) || raw.updatedAt < raw.createdAt || !Number.isInteger(raw.revision) || raw.revision < 1 || raw.revision > 128
      || !requestKey(raw.lastRequestId) || !plain(raw.requests) || Object.keys(raw.requests).length !== raw.revision
      || Object.entries(raw.requests).some(([request, present]) => !request.startsWith('r_') || !requestKey(request.slice(2)) || present !== true)
      || raw.requests[`r_${scope.createRequestId}`] !== true || raw.requests[`r_${raw.lastRequestId}`] !== true) throw corrupt();
    const canonical = { schemaVersion: 1, state: raw.state, id: raw.id, ownerId: scope.ownerId,
      createRequestId: scope.createRequestId, kind: scope.kind, createdAt: raw.createdAt, updatedAt: raw.updatedAt,
      revision: raw.revision, lastRequestId: raw.lastRequestId,
      requests: Object.fromEntries(Object.keys(raw.requests).sort().map(request => [request, true])), content: content(scope.kind, raw.content) };
    if (raw.bodyDigest !== bodyDigest(canonical, podId)) throw corrupt();
    return { ...canonical, bodyDigest: raw.bodyDigest };
  } catch { throw corrupt(); }
}
function bodyDigest(value, podId) {
  const { state, bodyDigest: ignored, ...body } = value;
  return hash({ podId, ...body, requests: Object.fromEntries(Object.keys(body.requests).sort().map(key => [key, true])) });
}
const sealed = (value, podId) => ({ ...value, bodyDigest: bodyDigest(value, podId) });
const view = value => ({ id: value.id, kind: value.kind, ownerId: value.ownerId, createdAt: value.createdAt,
  updatedAt: value.updatedAt, revision: value.revision, content: structuredClone(value.content) });
const sameContent = (left, right) => JSON.stringify(left) === JSON.stringify(right);
export const captureGroupScope = input => checkedScope(input);
export const groupIdForScope = input => idFor(checkedScope(input));
export function captureGroupStage(input, body) {
  const scope = checkedScope(input);
  return { scope, content: content(scope.kind, body) };
}
export function captureGroupPublication(input, revision) {
  const scope = checkedScope(input);
  if (!Number.isInteger(revision) || revision < 1 || revision > 128) throw invalid();
  return { scope, revision };
}
export function captureGroupId(input) {
  if (!exact(input, ['podId', 'id'])) throw invalid();
  const { podId, id } = input;
  if (!podKey(podId) || typeof id !== 'string' || !/^(?:message|plan)_[a-f0-9]{64}$/.test(id)) throw invalid();
  return { podId, id, kind: id.startsWith('plan_') ? 'meetup' : 'message' };
}
export function captureGroupIdChange(input, change, cancel = false) {
  const value = captureGroupId(input);
  if (typeof cancel !== 'boolean' || cancel && value.kind !== 'meetup'
    || !exact(change, cancel ? ['requestId', 'expectedRevision'] : ['requestId', 'expectedRevision', 'content'])) throw invalid();
  const { requestId, expectedRevision } = change;
  if (!requestKey(requestId) || !Number.isInteger(expectedRevision) || expectedRevision < 1 || expectedRevision > 128) throw invalid();
  return { ...value, change: { requestId, expectedRevision, ...(cancel ? {} : { content: content(value.kind, change.content) }) } };
}
export function captureGroupChange(input, change, original) {
  const scope = checkedScope(input);
  if (!exact(change, ['requestId', 'expectedRevision', 'content'])) throw invalid();
  const { requestId: id, expectedRevision, content: body } = change;
  if (!requestKey(id) || !Number.isInteger(expectedRevision) || expectedRevision < 1 || expectedRevision > 128) throw invalid();
  const captured = { scope, change: { requestId: id, expectedRevision, content: content(scope.kind, body) } };
  if (original !== undefined) {
    if (!exact(original, ['id', 'key']) || original.id !== idFor(scope) || parsedKey(original.key)?.id !== original.id) throw invalid();
    captured.placement = { id: original.id, key: original.key };
  }
  return captured;
}
// Individual controls always carry their original placement; unlike raw
// revision compatibility, omitted evidence must never select another path.
export function captureGroupRemoval(input, original) {
  const scope = checkedScope(input);
  if (!exact(original, ['id', 'key']) || original.id !== idFor(scope)
    || parsedKey(original.key)?.id !== original.id) throw invalid();
  return { scope, placement: { id: original.id, key: original.key } };
}
function pageOptions(podId, input) {
  if (!podKey(podId) || !plain(input) || Object.keys(input).some(key => !['limit', 'cursor', 'direction'].includes(key))) throw invalid();
  const { limit = 20, cursor = null, direction = 'asc' } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !['asc', 'desc'].includes(direction)) throw invalid();
  let key = null;
  if (cursor !== null) {
    if (typeof cursor !== 'string' || cursor.length > 512 || !/^pg1\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
    let value;
    try { value = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
    if (!exact(value, ['podId', 'direction', 'key']) || value.podId !== podId || value.direction !== direction
      || !parsedKey(value.key) || encodeCursor(podId, direction, value.key) !== cursor) throw invalid();
    key = value.key;
  }
  return { limit, cursor: key, direction };
}
const encodeCursor = (podId, direction, key) => 'pg1.' + Buffer.from(JSON.stringify({ podId, direction, key })).toString('base64url');
export function captureGroupHistory(podId, input = {}) {
  if (!plain(input)) throw invalid();
  const captured = { ...input }, options = pageOptions(podId, captured);
  return { limit: options.limit, cursor: captured.cursor ?? null, direction: options.direction };
}

// Trusted internal persistence only. Account/membership admission, whole-scope
// closure/discovery, lifecycle/export and caller response filtering are separate.
export class PodGroupStore {
  #removalReceipts = new WeakMap();
  constructor({ store, now = Date.now } = {}) {
    if (typeof store?.read !== 'function' || typeof store?.update !== 'function' || typeof store?.page !== 'function' || typeof now !== 'function') {
      throw new TypeError('Group content requires conditional read/update, bounded key pages and a clock.');
    }
    this.store = store; this.now = now;
  }
  async #change(path, change, check) {
    let expected;
    const raw = await io(() => this.store.update(path, current => {
      const next = change(current);
      // Freeze the exact final CAS candidate, including no-op retries. A shaped
      // but different ACK must not redirect creation or discard an erase witness.
      expected = JSON.stringify(check(next));
      return next;
    }));
    const saved = check(raw);
    if (expected === undefined || JSON.stringify(saved) !== expected) throw corrupt();
    return saved;
  }
  async #open(scope) {
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) throw unavailable();
    const found = placement(raw, idFor(scope));
    if (found.state === 'erased') throw erased();
    return found;
  }
  async #stillOpen(scope, key) {
    if ((await this.#open(scope)).key !== key) throw corrupt();
  }
  async stage(input, body) {
    const { scope, content: savedContent } = captureGroupStage(input, body), id = idFor(scope), createdAt = this.now();
    if (!time(createdAt)) throw corrupt();
    const reserved = await this.#change(locatorPath(scope), current => {
      if (current !== null) return current;
      return { schemaVersion: 1, state: 'open', key: `i_${String(createdAt).padStart(16, '0')}_${id}` };
    }, value => placement(value, id));
    if (reserved.state === 'erased') throw erased();
    const firstTime = parsedKey(reserved.key).createdAt;
    const raw = await this.#change(bodyPath(scope.podId, reserved.key), current => {
      if (current !== null) {
        const existing = record(current, scope.podId, reserved.key);
        if (existing.state === 'erased') throw erased();
        if (existing.revision !== 1 || !sameContent(existing.content, savedContent)) throw conflict();
        return current;
      }
      return sealed({ schemaVersion: 1, state: 'staged', id, ownerId: scope.ownerId, createRequestId: scope.createRequestId,
        kind: scope.kind, createdAt: firstTime, updatedAt: firstTime, revision: 1, lastRequestId: scope.createRequestId,
        requests: { [`r_${scope.createRequestId}`]: true }, content: savedContent }, scope.podId);
    }, value => record(value, scope.podId, reserved.key));
    const saved = record(raw, scope.podId, reserved.key);
    if (saved.state === 'erased' || saved.revision !== 1 || !sameContent(saved.content, savedContent)) throw corrupt();
    await this.#stillOpen(scope, reserved.key);
    return view(saved);
  }
  async publish(input, expectedRevision) {
    const { scope } = captureGroupPublication(input, expectedRevision);
    const found = await this.#open(scope);
    const raw = await this.#change(bodyPath(scope.podId, found.key), current => {
      if (current === null) throw unavailable();
      const saved = record(current, scope.podId, found.key);
      if (saved.state === 'erased') throw erased();
      if (saved.revision !== expectedRevision) throw conflict();
      return saved.state === 'published' ? current : { ...saved, state: 'published' };
    }, value => record(value, scope.podId, found.key));
    const saved = record(raw, scope.podId, found.key);
    if (saved.state !== 'published' || saved.revision !== expectedRevision) throw corrupt();
    await this.#stillOpen(scope, found.key); return view(saved);
  }
  async revise(input, change, original) {
    const { scope, change: { requestId, expectedRevision, content: savedContent }, placement: originalPlacement } = captureGroupChange(input, change, original), updatedAt = this.now();
    if (!time(updatedAt)) throw corrupt();
    const found = await this.#open(scope);
    if (originalPlacement && found.key !== originalPlacement.key) throw corrupt();
    const raw = await this.#change(bodyPath(scope.podId, found.key), current => {
      if (current === null) throw unavailable();
      const saved = record(current, scope.podId, found.key);
      if (saved.state === 'erased') throw erased();
      if (originalPlacement && saved.state !== 'published') throw unavailable();
      if (saved.requests[`r_${requestId}`]) {
        if (saved.lastRequestId !== requestId || saved.revision !== expectedRevision + 1 || !sameContent(saved.content, savedContent)) throw conflict();
        return current;
      }
      if (saved.revision !== expectedRevision) throw conflict();
      if (saved.revision === 128) throw full();
      return sealed({ ...saved, content: savedContent, revision: saved.revision + 1, lastRequestId: requestId,
        requests: { ...saved.requests, [`r_${requestId}`]: true }, updatedAt: Math.max(saved.updatedAt, updatedAt) }, scope.podId);
    }, value => record(value, scope.podId, found.key));
    const saved = record(raw, scope.podId, found.key);
    if (saved.state === 'erased' || saved.lastRequestId !== requestId || saved.revision !== expectedRevision + 1 || !sameContent(saved.content, savedContent)) throw corrupt();
    await this.#stillOpen(scope, found.key); return view(saved);
  }
  async readPublished(input) {
    const scope = checkedScope(input), raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) return null;
    const found = placement(raw, idFor(scope)); if (found.state === 'erased') return null;
    const body = await io(() => this.store.read(bodyPath(scope.podId, found.key)));
    const saved = body === null ? null : record(body, scope.podId, found.key);
    try { await this.#stillOpen(scope, found.key); } catch (error) { if (error.code === 'GROUP_CONTENT_ERASED') return null; throw error; }
    return saved?.state === 'published' ? view(saved) : null;
  }
  // Owned export may retain a saved staged body. Missing body material is an
  // observation, never proof that this registered target was never saved.
  async readOwned(input) {
    const scope = checkedScope(input), id = idFor(scope);
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) return { state: 'body-unobserved', id, placement: { id, key: null } };
    const found = placement(raw, id);
    if (found.state === 'erased') return null;
    const body = await io(() => this.store.read(bodyPath(scope.podId, found.key)));
    const saved = body === null ? null : record(body, scope.podId, found.key);
    const afterRaw = await io(() => this.store.read(locatorPath(scope)));
    if (afterRaw === null) throw corrupt();
    const after = placement(afterRaw, id);
    if (after.state === 'erased') return null;
    if (after.key !== found.key) throw corrupt();
    const observed = { id, key: found.key };
    if (saved === null) return { state: 'body-unobserved', id, placement: observed };
    if (saved.state === 'erased') return null;
    if (saved.id !== id || saved.ownerId !== scope.ownerId || saved.createRequestId !== scope.createRequestId
      || saved.kind !== scope.kind) throw corrupt();
    return { state: saved.state, entry: view(saved), placement: observed };
  }
  async isOwnedRetained(input, original) {
    const scope = checkedScope(input);
    if (!exact(original, ['id', 'key']) || original.id !== idFor(scope)) throw invalid();
    if (original.key !== null) return this.isRetained(scope, original);
    // With no original locator, a later open placement still permits only the
    // fixed no-body observation. Do not fetch or infer any newly saved payload.
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) return true;
    return placement(raw, original.id).state !== 'erased';
  }
  // Known-ID resolution is trusted internal composition, not a user DTO.
  async resolvePublished(podId, id) {
    const value = captureGroupId({ podId, id }), path = `${root(value.podId)}/locators/${value.id}.json`;
    const raw = await io(() => this.store.read(path));
    if (raw === null) return null;
    const found = placement(raw, value.id);
    if (found.state === 'erased') return null;
    const body = await io(() => this.store.read(bodyPath(value.podId, found.key)));
    const saved = body === null ? null : record(body, value.podId, found.key);
    const afterRaw = await io(() => this.store.read(path));
    if (afterRaw === null) throw corrupt();
    const after = placement(afterRaw, value.id);
    if (after.state === 'erased') return null;
    if (after.key !== found.key) throw corrupt();
    if (saved?.state !== 'published') return null;
    const resolved = checkedScope({ podId: value.podId, ownerId: saved.ownerId, createRequestId: saved.createRequestId, kind: saved.kind });
    if (saved.id !== value.id || saved.kind !== value.kind) throw corrupt();
    return { scope: resolved, entry: view(saved), placement: { id: value.id, key: found.key } };
  }
  // Revalidate a previously observed published placement without fetching body data.
  async isRetained(input, original) {
    const scope = checkedScope(input);
    if (!exact(original, ['id', 'key'])) throw invalid();
    const { id, key } = original;
    if (id !== idFor(scope) || parsedKey(key)?.id !== id) throw invalid();
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) throw corrupt();
    const found = placement(raw, id);
    if (found.state === 'erased') return false;
    if (found.key !== key) throw corrupt();
    return true;
  }
  // A raw retained enrollment supplies the literal scope. An open point also
  // needs current published evidence; a closed point supplies only an exact
  // retained-key drain route, never a claim of prior publication.
  async resolveRemoval(input, id) { return this.#resolveRemoval(input, id); }
  async #resolveRemoval(input, id, expectedKey) {
    const scope = checkedScope(input), requested = captureGroupId({ podId: scope.podId, id });
    if (requested.id !== idFor(scope) || requested.kind !== scope.kind) throw invalid();
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) { if (expectedKey !== undefined) throw corrupt(); return null; }
    const found = placement(raw, requested.id);
    // A required original placement cannot follow a later locator to any
    // replacement body, even when that new key is otherwise well shaped.
    if (expectedKey !== undefined && found.key !== expectedKey) throw corrupt();
    if (found.state === 'erased') return found.key ? { id: requested.id, key: found.key } : null;
    const body = await io(() => this.store.read(bodyPath(scope.podId, found.key)));
    const saved = body === null ? null : record(body, scope.podId, found.key);
    if (saved?.state !== 'published') return null;
    if (saved.id !== requested.id || saved.ownerId !== scope.ownerId
      || saved.createRequestId !== scope.createRequestId || saved.kind !== scope.kind) throw corrupt();
    const afterRaw = await io(() => this.store.read(locatorPath(scope)));
    if (afterRaw === null) throw corrupt();
    const after = placement(afterRaw, requested.id);
    if (after.key !== found.key) throw corrupt();
    return { id: requested.id, key: found.key };
  }
  async removePublished(input, original) {
    const { scope, placement: retained } = captureGroupRemoval(input, original);
    // Re-admit immediately before dispatch, still pinned to the supplied key.
    const admitted = await this.#resolveRemoval(scope, retained.id, retained.key);
    if (!admitted) throw unavailable();
    if (admitted.key !== retained.key) throw corrupt();
    const closed = await this.#change(locatorPath(scope), current => {
      if (current === null) throw corrupt();
      const found = placement(current, retained.id);
      if (found.key !== retained.key) throw corrupt();
      return { schemaVersion: 1, state: 'erased', key: retained.key };
    }, value => placement(value, retained.id));
    if (closed.state !== 'erased' || closed.key !== retained.key) throw corrupt();
    await this.#change(bodyPath(scope.podId, retained.key), current => {
      if (current === null) throw corrupt();
      const saved = record(current, scope.podId, retained.key);
      if (saved.state !== 'erased') {
        if (saved.state !== 'published') throw unavailable();
        if (saved.id !== retained.id || saved.ownerId !== scope.ownerId
          || saved.createRequestId !== scope.createRequestId || saved.kind !== scope.kind) throw corrupt();
      }
      return tombstone();
    }, value => {
      if (!exact(value, ['schemaVersion', 'state']) || value.schemaVersion !== 1 || value.state !== 'erased') throw corrupt();
      return tombstone();
    });
    // Only a strict drain ACK mints this payload-free, point-instance proof.
    const receipt = Object.freeze(Object.create(null));
    this.#removalReceipts.set(receipt, { scope, placement: retained });
    return receipt;
  }
  async finalizeRemoval(input, original, receipt) {
    const witnessed = this.#removalReceipts.get(receipt);
    if (!witnessed) throw invalid();
    // Consume before validating bindings, I/O, failures or synchronous reentry.
    this.#removalReceipts.delete(receipt);
    const { scope, placement: retained } = captureGroupRemoval(input, original);
    if (JSON.stringify(scope) !== JSON.stringify(witnessed.scope)
      || retained.id !== witnessed.placement.id || retained.key !== witnessed.placement.key) throw invalid();
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) throw corrupt();
    const found = placement(raw, retained.id);
    if (found.state !== 'erased' || found.key !== retained.key) throw corrupt();
    // The strict tombstone ACK above proves the drain. All canonical body
    // writers reject that absorbing state; the same terminal fence preserves
    // it through late authority waits without fetching body data again.
    return { removed: true };
  }
  async erase(input) {
    const scope = checkedScope(input), id = idFor(scope);
    // Close the locator before deleting body fields. The retained key is a
    // non-content cleanup witness, including after interruption or corruption.
    const closed = await this.#change(locatorPath(scope), current => {
      const found = current === null ? { key: '' } : placement(current, id);
      return { schemaVersion: 1, state: 'erased', key: found.key };
    }, value => placement(value, id));
    if (closed.state !== 'erased') throw corrupt();
    if (closed.key) {
      const saved = await this.#change(bodyPath(scope.podId, closed.key), () => tombstone(), value => {
        if (!exact(value, ['schemaVersion', 'state']) || value.schemaVersion !== 1 || value.state !== 'erased') throw corrupt();
        return tombstone();
      });
      if (!exact(saved, ['schemaVersion', 'state']) || saved.schemaVersion !== 1 || saved.state !== 'erased') throw corrupt();
    }
    return { erased: true };
  }
  // Exact scopes stay inside trusted composition; member DTOs use history().
  async historyCandidates(podId, input = {}) {
    const options = pageOptions(podId, input);
    const page = await io(() => this.store.page(`${root(podId)}/entries.json`, options));
    if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > options.limit
      || page.nextCursor !== null && (!parsedKey(page.nextCursor) || page.nextCursor !== page.items.at(-1)?.key)) throw corrupt();
    const candidates = []; let previous = options.cursor;
    for (const row of page.items) {
      if (!exact(row, ['key', 'value']) || !parsedKey(row.key) || previous !== null
        && (options.direction === 'asc' ? row.key <= previous : row.key >= previous)) throw corrupt();
      previous = row.key;
      const saved = record(row.value, podId, row.key);
      if (saved.state !== 'published') continue;
      const scope = checkedScope({ podId, ownerId: saved.ownerId, createRequestId: saved.createRequestId, kind: saved.kind });
      const raw = await io(() => this.store.read(locatorPath(scope)));
      if (raw === null) throw corrupt();
      const found = placement(raw, saved.id);
      if (found.state === 'erased') continue;
      if (found.key !== row.key) throw corrupt();
      candidates.push({ scope, entry: view(saved) });
    }
    return { candidates, nextCursor: page.nextCursor === null ? null : encodeCursor(podId, options.direction, page.nextCursor) };
  }
  async history(podId, input = {}) {
    const { candidates, nextCursor } = await this.historyCandidates(podId, input);
    return { entries: candidates.map(candidate => candidate.entry), nextCursor };
  }
}
