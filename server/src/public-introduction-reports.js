import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PublicIntroductions, introductionAccount, introductionId, introductionIdFor, introductionReportId, introductionShape as exact } from './public-introductions.js';

const empty = { state: 'closed' }, maxReferences = 24;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const stamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const request = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const reason = value => ['spam', 'harassment', 'other'].includes(value);
export const reportFailure = (suffix, status = 503) =>
  Object.assign(new Error('Public introduction report is unavailable.'), { code: 'INTRODUCTION_REPORT_' + suffix, status });
const invalid = () => reportFailure('INPUT', 400);

export function captureSubmission(input) {
  if (!exact(input, ['introductionId', 'publicationRevision', 'reason', 'requestId']) || !introductionId(input.introductionId)
    || !positive(input.publicationRevision) || !reason(input.reason) || !request(input.requestId)) throw invalid();
  return structuredClone(input);
}
export function captureReview(input, deciding) {
  const finishing = deciding && input?.action === 'finish-hide';
  if (!exact(input, ['reportId', ...(finishing ? ['action'] : deciding ? ['action', 'requestId'] : [])]) || !introductionReportId(input.reportId)
    || deciding && !finishing && (!['decline', 'hide'].includes(input.action) || !request(input.requestId))) throw invalid();
  return structuredClone(input);
}
export const reportIdFor = (reporter, source, revision) => 'introduction_report_' + hash([reporter, source, revision]);
export const reportDecisionKey = (moderator, action, requestId) => hash([moderator, action, requestId]);
const projectReport = (sourceField, id, point) => ({ reportId: id, [sourceField]: point[sourceField], publicationRevision: point.publicationRevision,
  reason: point.reason, submittedAt: point.submittedAt, state: point.state === 'hiding' ? 'open' : point.state });
export const reportExport = (id, point) => projectReport('introductionId', id, point);

export function createBoundedPublicReportRepository({ base, scope, sourceField, idFor, validId, validSource, fail, sourceBinding, sourceKey }) {
  const invalid = () => fail('INPUT', 400), conflict = () => fail('CONFLICT', 409);
  const unavailable = () => fail('UNAVAILABLE', 404), corrupt = () => fail('STORAGE');
  const reportPath = id => {
    if (!validId(id)) throw invalid();
    return base + 's-v1/' + id + '.json';
  };
  const accountPath = (account, section) => {
    if (!introductionAccount(account)) throw invalid();
    return base + '-' + section + '-v1/' + account + '.json';
  };
  const actorFields = ['reporterId', 'authorId', sourceField, 'publicationRevision', ...(sourceBinding ? ['sourceBinding'] : [])];
  function decodePoint(raw, id) {
    if (raw === null || isDeepStrictEqual(raw, empty)) return raw;
    const erasing = raw?.state === 'erasing';
    const decided = ['hiding', 'hidden', 'declined'].includes(raw?.state);
    const expected = erasing ? ['state', ...actorFields, 'pendingHide', ...(raw.reporterSlot !== undefined ? ['reporterSlot'] : [])]
      : ['state', ...actorFields, 'reason', 'submittedAt', 'requestKey', ...(decided ? ['decisionKey'] : [])];
    if (!exact(raw, expected)) throw corrupt();
    if (sourceBinding) {
      try { raw = { ...raw, sourceBinding: sourceBinding.capture(raw.sourceBinding, raw.authorId, raw.state) }; }
      catch { throw corrupt(); }
    }
    const validActors = point => introductionAccount(point.reporterId) && introductionAccount(point.authorId)
      && point.reporterId !== point.authorId && validSource(point[sourceField], point.authorId)
      && positive(point.publicationRevision) && idFor(point.reporterId, point[sourceField], point.publicationRevision, point.sourceBinding) === id;
    if (erasing) {
      if (!validActors(raw) || typeof raw.pendingHide !== 'boolean' || raw.reporterSlot !== undefined && !hex(raw.reporterSlot)) throw corrupt();
      return raw;
    }
    if (raw.state !== 'open' && !decided || !validActors(raw)
      || !reason(raw.reason) || !stamp(raw.submittedAt) || !hex(raw.requestKey) || decided && !hex(raw.decisionKey)) throw corrupt();
    return raw;
  }
  const active = point => point && !['erasing', 'closed'].includes(point.state);
  const plain = value => value && [Object.prototype, null].includes(Object.getPrototypeOf(value));
  const records = row => row?.reports ?? {};
  const validRef = ref => exact(ref, ['role', ...(sourceBinding ? ['sourceTag'] : [])]) && ref.role === 'author' && (!sourceBinding || hex(ref.sourceTag))
    || sourceKey && exact(ref, ['role', 'sourceTag']) && ref.role === 'author' && hex(ref.sourceTag)
    || exact(ref, ['role', 'requestKey', 'intentKey']) && ref.role === 'reporter' && hex(ref.requestKey) && hex(ref.intentKey);
  function decodeReferences(raw) {
    if (raw === null || isDeepStrictEqual(raw, empty)) return raw;
    const hasRows = Object.hasOwn(raw ?? {}, 'reports');
    if (!exact(raw, ['state', 'generation', ...(hasRows ? ['reports'] : []), ...(raw?.history === true ? ['history'] : [])]) || !['active', 'closing'].includes(raw.state)
      || !positive(raw.generation) || hasRows && !plain(raw.reports)) throw corrupt();
    const rows = Object.entries(records(raw));
    if (rows.length > maxReferences || !rows.every(([id, ref]) => validId(id) && validRef(ref))) throw corrupt();
    return raw;
  }
  function nextReferences(current, state, reports) {
    const generation = (current?.generation ?? 0) + 1;
    if (!positive(generation)) throw corrupt();
    return { state, generation, ...(current?.history ? { history: true } : {}), ...(Object.keys(reports).length ? { reports } : {}) };
  }
  const reporterRef = (requestKey, reason) => ({ role: 'reporter', requestKey, intentKey: hash([requestKey, reason]) });
  const authorRef = point => ({ role: 'author', ...(sourceBinding ? { sourceTag: sourceBinding.tag(point.sourceBinding) }
    : sourceKey ? { sourceTag: sourceKey(point[sourceField]) } : {}) });
  // Older Come Play reservations lack the card tag. The exact report point
  // identifies their card. Any archived copy always carries the derived tag.
  const sameRef = (actual, expected) => isDeepStrictEqual(actual, expected)
    || !!sourceKey && actual?.role === 'author' && actual.sourceTag === undefined && expected.role === 'author';
  const reportRefs = (id, point) => [[point.reporterId, id, reporterRef(point.requestKey, point.reason)], [point.authorId, id, authorRef(point)]];

  // Points remain canonical. A settled reference moves to one individually
  // fenced leaf. Reporter slots preserve cross-publication request-key checks.
  const historyRoot = account => base + '-history-v1/' + hash(account);
  const slotFor = (id, ref) => ref.role === 'reporter' ? 'r_' + hash(ref.requestKey) : 'a_' + (ref.sourceTag ?? '') + '_' + hash(id);
  const leaf = (account, slot) => historyRoot(account) + '/' + slot + '.json';
  function decodeLeaf(raw, slot) {
    if (raw === null || isDeepStrictEqual(raw, empty)) return raw;
    if (!exact(raw, ['id', 'ref']) || !validId(raw.id) || !validRef(raw.ref) || slotFor(raw.id, raw.ref) !== slot) throw corrupt();
    return raw;
  }

  return class {
    constructor(store, clearReceipt, hidePending, retainSource) {
      this.store = store; this.clearReceipt = clearReceipt; this.hidePending = hidePending; this.retainSource = retainSource;
    }
    async grant(account) {
      const raw = await this.store.read(accountPath(account, 'grants'));
      return exact(raw, ['scope', 'revision', 'active']) && raw.scope === scope && raw.active === true && positive(raw.revision)
        ? raw.revision : null;
    }
    async read(id) { return decodePoint(await this.store.read(reportPath(id)), id); }
    async #refs(account) { return decodeReferences(await this.store.read(accountPath(account, 'refs'))); }
    async #historyRef(account, id, ref) {
      const slot = slotFor(id, ref);
      return decodeLeaf(await this.store.read(leaf(account, slot)), slot);
    }
    async #historyPage(account, prefix, cursor = prefix || null, limit = maxReferences) {
      const page = await this.store.page(historyRoot(account) + '.json', { cursor, limit });
      const entries = [];
      for (const { key, value } of page.items) {
        if (!key.startsWith(prefix)) return { entries, nextCursor: null };
        const row = decodeLeaf(value, key);
        if (row?.ref) entries.push([row.id, row.ref]);
      }
      return { entries, nextCursor: page.nextCursor };
    }
    async #register(account, id, ref, beforeWrite, seal = false) {
      let checkHistory;
      const add = () => this.store.update(accountPath(account, 'refs'), raw => {
        const current = decodeReferences(raw);
        checkHistory = current?.history;
        if (current && current.state !== 'active') throw unavailable();
        const reports = records(current), old = reports[id];
        if (old) {
          if (!sameRef(old, ref)) throw conflict();
          checkHistory = false;
          return seal ? nextReferences(current, 'active', reports) : raw;
        }
        if (ref.role === 'reporter' && Object.values(reports).some(row => row.requestKey === ref.requestKey)) throw conflict();
        if (Object.keys(reports).length >= maxReferences) throw fail('LIMIT', 409);
        return nextReferences(current, 'active', { ...reports, [id]: ref });
      }, { beforeWrite: async () => {
        if (checkHistory && await this.#historyRef(account, id, ref)) throw conflict();
        await beforeWrite();
      } });
      try { await add(); } catch (error) {
        if (error?.code !== fail('LIMIT').code || !await this.#makeRoom(account)) throw error;
        await add();
      }
    }
    async #makeRoom(account, root) {
      root ??= await this.#refs(account);
      if (root?.state !== 'active') return false;
      const rows = Object.entries(records(root));
      if (rows.length < maxReferences) return true;
      // Never expire an absent reservation, a pending Hide or an interrupted
      // erasure. Only examine the bounded active set on capacity pressure.
      const points = await Promise.all(rows.map(([id]) => this.read(id)));
      for (const [i, [id, ref]] of rows.entries()) {
        const point = points[i];
        if (point?.state !== 'closed') {
          if (point?.state !== 'declined' && !(point?.state === 'hidden' && !await this.hidePending(point, id))) continue;
          const [owner, , expected] = reportRefs(id, point)[ref.role === 'reporter' ? 0 : 1];
          if (owner !== account || !sameRef(ref, expected)) throw corrupt();
          // Advertise the index before any copy. A closing account must
          // fence a delayed copy even if its destination is still absent.
          if (!root.history || !isDeepStrictEqual(ref, expected)) await this.store.update(accountPath(account, 'refs'), raw => {
            const current = decodeReferences(raw);
            if (current?.state !== 'active') throw unavailable();
            if (!isDeepStrictEqual(records(current)[id], ref)) return raw;
            // Add a missing legacy card tag before a copy can race erasure.
            return { ...nextReferences(current, 'active', { ...records(current), [id]: expected }), history: true };
          });
          const slot = slotFor(id, expected), wanted = { id, ref: expected };
          const saved = await this.store.update(leaf(account, slot), raw => {
            const old = decodeLeaf(raw, slot);
            if (old && !isDeepStrictEqual(old, wanted)) throw unavailable();
            return old ?? wanted;
          }, { beforeWrite: async () => {
            const current = await this.#refs(account);
            if (current?.state !== 'active' || !current.history || !isDeepStrictEqual(records(current)[id], expected)
              || !isDeepStrictEqual(await this.read(id), point)) throw unavailable();
          } });
          if (!isDeepStrictEqual(saved, wanted)) throw corrupt();
          await this.#forget(account, id, expected);
        } else {
          await this.#forget(account, id, ref);
        }
        return true;
      }
      return false;
    }
    async #hasRef(account, id, ref) {
      const root = await this.#refs(account);
      if (root?.state !== 'active') return false;
      const current = records(root)[id];
      if (current) return sameRef(current, ref);
      return !!root.history && isDeepStrictEqual(await this.#historyRef(account, id, ref), { id, ref });
    }
    async retained(id, point) {
      const refs = await Promise.all(reportRefs(id, point).map(args => this.#hasRef(...args)));
      return refs.every(Boolean);
    }
    submission(id, input, reporter, author, submittedAt, binding) {
      return decodePoint({ state: 'open', reporterId: reporter, authorId: author, [sourceField]: input[sourceField],
        publicationRevision: input.publicationRevision, reason: input.reason, submittedAt, requestKey: hash(input.requestId),
        ...(sourceBinding ? { sourceBinding: binding } : {}) }, id);
    }
    matchesSubmission(point, input) {
      return active(point) && point[sourceField] === input[sourceField] && point.publicationRevision === input.publicationRevision
        && point.reason === input.reason && point.requestKey === hash(input.requestId);
    }
    async retireSubmission(id, reporter, author, input, binding) {
      const ref = reporterRef(hash(input.requestId), input.reason);
      if (await this.#hasRef(reporter, id, ref)) await this.#retireUnaccepted(id, [reporter, id, ref], author && [author, id, authorRef({ sourceBinding: binding, [sourceField]: input[sourceField] })]);
    }
    async #retireUnaccepted(id, reporter, author) {
      const saved = await this.store.update(reportPath(id), raw => decodePoint(raw, id) ? raw : empty);
      // The CAS either fences the absent point or sees a legitimate concurrent
      // submission. Only the former can release its reservations.
      if (!isDeepStrictEqual(saved, empty)) return;
      await this.#forget(...reporter);
      if (author) await this.#forget(...author);
    }
    async create(id, point, confirm, confirmSource) {
      const [reporter, author] = reportRefs(id, point);
      await this.#register(...reporter, async () => {
        const peer = await this.#refs(point.authorId);
        if (peer && peer.state !== 'active') throw unavailable();
        if (peer && !records(peer)[id] && !await this.#makeRoom(point.authorId, peer)) throw fail('LIMIT', 409);
      });
      let paired = false;
      try {
        await this.#register(...author, async () => {
          if (!await this.#hasRef(...reporter)) throw unavailable();
          if (confirmSource) await confirmSource();
        }, true);
        paired = true;
        // A competing attempt that lost the last publisher slot may still
        // hold a conditional release of this reporter reservation. Advance its
        // generation after pairing so the release must recheck the publisher.
        await this.#register(...reporter, async () => {
          if (!await this.#hasRef(...author)) throw unavailable();
        }, true);
        const saved = await this.store.update(reportPath(id), raw => {
          const current = decodePoint(raw, id);
          if (current && !active(current)) throw unavailable();
          if (current && (current.requestKey !== point.requestKey || current.reason !== point.reason
            || sourceBinding && !isDeepStrictEqual(current.sourceBinding, point.sourceBinding))) throw conflict();
          return current ? raw : point;
        }, { beforeWrite: confirm });
        return decodePoint(saved, id);
      } catch (error) {
        if (error?.code === fail('LIMIT').code) {
          // Capacity is temporary. Do not turn it into an erasure tombstone.
          const [reservation, counterpart] = paired ? [author, reporter] : [reporter, author];
          await this.#forget(...reservation, { beforeWrite: async () => {
            if (await this.#hasRef(...counterpart) || await this.read(id)) throw error;
          } });
          throw error;
        }
        // A definitive failure to enroll the pair must not fill a surviving
        // account's cap. Keep reservations after an uncertain native write.
        if ([fail('UNAVAILABLE').code, fail('SOURCE_CHANGED').code].includes(error?.code))
          await this.#retireUnaccepted(id, reporter, author);
        throw error;
      }
    }
    async transition(id, previous, state, decisionKey, beforeWrite, hideTarget) {
      const next = { ...previous, state, decisionKey };
      if (hideTarget !== undefined) {
        if (state !== 'hiding' || previous.state !== 'open' || !sourceBinding) throw invalid();
        next.sourceBinding = { ...previous.sourceBinding, hideTarget };
        decodePoint(next, id);
      } else if (state === 'declined' && previous.sourceBinding?.hideTarget === 'post') {
        next.sourceBinding = { ...previous.sourceBinding };
        delete next.sourceBinding.hideTarget;
      }
      const saved = await this.store.update(reportPath(id), raw => {
        const current = decodePoint(raw, id);
        if (!active(current)) throw unavailable();
        if (isDeepStrictEqual(current, next)) return raw;
        if (!isDeepStrictEqual(current, previous)) throw conflict();
        return next;
      }, { beforeWrite });
      return decodePoint(saved, id);
    }
    async export(account, more) {
      const { rows, nextCursor } = await this.exportPage(account);
      if (nextCursor) {
        if (!more) throw fail('EXPORT_PAGE_REQUIRED', 406);
        more(nextCursor);
      }
      return rows;
    }
    async exportPage(account, cursor = null) {
      const root = await this.#refs(account);
      const position = key => key + '.' + hash([base, account, root?.generation, key]);
      let start = 'r_', nextCursor = null;
      if (cursor !== null) {
        if (!root?.history || root.state !== 'active' || typeof cursor !== 'string' || !/^r_[a-f0-9]{64}\.[a-f0-9]{64}$/.test(cursor)
          || position(cursor.slice(0, 66)) !== cursor) throw conflict();
        start = cursor.slice(0, 66);
      }
      if (root?.state !== 'active') return { rows: [], nextCursor };
      const owned = cursor ? [] : Object.entries(records(root)).filter(([, ref]) => ref.role === 'reporter');
      if (root.history) {
        const page = await this.#historyPage(account, 'r_', start);
        // During a copy the bounded active index remains authoritative.
        owned.push(...page.entries.filter(([id]) => !records(root)[id]));
        if (page.nextCursor) nextCursor = position(page.nextCursor);
      }
      const entries = await Promise.all(owned.map(async ([id, ref]) => {
        const point = await this.read(id);
        if (!active(point)) return null;
        if (point.reporterId !== account || !isDeepStrictEqual(ref, reporterRef(point.requestKey, point.reason))) throw corrupt();
        if (this.retainSource && !await this.retainSource(point)) return null;
        return projectReport(sourceField, id, point);
      }));
      if (!isDeepStrictEqual(await this.#refs(account), root)) throw corrupt();
      return { rows: entries.filter(Boolean), nextCursor };
    }
    // Review the current pilot’s publishers, never a global report tree. An
    // author reference also covers a report filed by a non-roster guest.
    async reviewPage(authors, offset, inspect, confirm) {
      const refs = await Promise.all(authors.map(async account => {
        const root = await this.#refs(account);
        if (root?.state !== 'active') return [];
        return Object.entries(records(root)).filter(([, ref]) => ref.role === 'author')
          .map(([id, ref]) => ({ id, ref, account }));
      }));
      const ordered = refs.flat().sort((a, b) => a.id.localeCompare(b.id));
      const selected = ordered.slice(offset, offset + 6);
      const checked = await Promise.all(selected.map(async ({ id, ref, account }) => {
        const point = await this.read(id);
        if (!active(point) || point.state === 'declined' || point.authorId !== account
          || !sameRef(ref, authorRef(point))) return null;
        if (point.state === 'open') return { id, point, pendingHide: false };
        // Only a Hide in progress or its receipt requires detailed recovery checks.
        let detail;
        try { detail = await inspect(id); }
        catch (cause) { if (cause?.status === 404) return null; throw cause; }
        const { report } = detail.data;
        const pendingHide = !!(detail.canFinishHide || report.canFinishHide || report.hidePending);
        if (report.state !== 'open' && !pendingHide) return null;
        return { id, point, pendingHide };
      }));
      const items = await Promise.all(checked.filter(Boolean).map(async ({ id, point, pendingHide }) => {
        try { await confirm(id, point); }
        catch (cause) { if ([404, 409].includes(cause?.status)) return null; throw cause; }
        return { reportId: id, reason: point.reason, submittedAt: point.submittedAt, pendingHide };
      }));
      return { items: items.filter(Boolean), more: ordered.length > offset + 6 };
    }
    async pending(account) {
      const root = await this.#refs(account);
      return Boolean(root && root.state !== 'closed' || await this.store.read(accountPath(account, 'grants')) !== null);
    }
    async #forget(account, id, wanted, { fence = false, slot, beforeWrite } = {}) {
      let expected, previous;
      const saved = await this.store.update(accountPath(account, 'refs'), raw => {
        expected = raw;
        const current = decodeReferences(raw);
        previous = current;
        if (current && current.state !== 'active') return raw;
        const ref = records(current)[id];
        if (ref && !(typeof wanted === 'string' ? ref.role === wanted : sameRef(ref, wanted))) {
          if (fence) throw corrupt();
          return raw;
        }
        if (!ref && !fence) return raw;
        const reports = { ...records(current) }; delete reports[id];
        // A durable generation change makes a held peer CAS with an old tag
        // retry even when this reference had yet to arrive.
        expected = nextReferences(current, 'active', reports);
        return expected;
      }, { beforeWrite: async () => {
        if (beforeWrite) await beforeWrite();
        if (slot && previous?.history && (records(previous)[id] || (await this.store.read(leaf(account, slot)))?.id === id)) {
          await this.#closeSlot(account, slot, id);
        }
      } });
      if (!isDeepStrictEqual(saved, expected)) throw corrupt();
    }
    async #closeSlot(account, slot, id) {
      // A simultaneous copy may already have passed beforeWrite on a null
      // leaf. A terminal marker defeats that PUT without retaining the ref.
      const saved = await this.store.update(leaf(account, slot), raw => {
        const row = decodeLeaf(raw, slot);
        if (row?.id && row.id !== id) throw corrupt();
        return empty;
      });
      if (!isDeepStrictEqual(saved, empty)) throw corrupt();
    }
    async #eraseHistory(account, prefix = '') {
      // One bounded pass per explicit deletion attempt. The ordinary deletion
      // journal must stay pending until all referenced points are closed.
      const path = base + '-cleanup-v1/' + hash([account, prefix]) + '.json';
      const progress = await this.store.read(path);
      if (isDeepStrictEqual(progress, empty)) return true;
      if (progress !== null && (!exact(progress, ['after']) || typeof progress.after !== 'string'
        || !progress.after.startsWith(prefix) || !/^(?:a_(?:[a-f0-9]{64})?_|r_)[a-f0-9]{64}$/.test(progress.after))) throw corrupt();
      const { entries, nextCursor } = await this.#historyPage(account, prefix, progress?.after, 2 * maxReferences);
      for (const [id, ref] of entries) {
        await this.#erasePoint(account, id, ref);
        await this.#closeSlot(account, slotFor(id, ref), id);
        if (prefix) await this.#forget(account, id, ref, { fence: true });
      }
      const saved = await this.store.update(path, raw => isDeepStrictEqual(raw, progress)
        ? nextCursor ? { after: nextCursor } : empty : raw);
      return isDeepStrictEqual(saved, empty);
    }
    async erase(account) {
      const path = accountPath(account, 'refs');
      const root = decodeReferences(await this.store.update(path, raw => {
        const current = decodeReferences(raw);
        return !current ? empty : current.state === 'active' ? nextReferences(current, 'closing', records(current)) : raw;
      }));
      if (!root || root.state === 'active') throw corrupt();
      if (await this.store.update(accountPath(account, 'grants'), () => null) !== null) throw corrupt();
      if (root.state === 'closed') return;
      for (const [id, ref] of Object.entries(records(root))) {
        await this.#erasePoint(account, id, ref);
        if (root.history) await this.#closeSlot(account, slotFor(id, ref), id);
      }
      if (root.history && !await this.#eraseHistory(account)) throw fail('CLEANUP_PENDING');
      if (!isDeepStrictEqual(await this.store.update(path, () => empty), empty)) throw corrupt();
    }
    async eraseSource(account, sourceTag) {
      if (!sourceBinding && !sourceKey || !hex(sourceTag)) throw invalid();
      // Invalidate a held author-reference PUT, even if no reference for
      // this source has reached storage yet. A CAS retry rechecks the source.
      const root = decodeReferences(await this.store.update(accountPath(account, 'refs'), raw => {
        const current = decodeReferences(raw);
        return !current || current.state === 'active' ? nextReferences(current, 'active', records(current)) : raw;
      }));
      for (const [id, ref] of Object.entries(records(root))) {
        if (ref.role !== 'author') continue;
        let tag = ref.sourceTag;
        if (sourceKey && !tag) {
          const point = await this.read(id);
          if (!point) continue;
          // The last attempt may have closed a legacy point but lost the
          // acknowledgement. Only a terminal point can safely lose its link.
          if (point.state === 'closed') {
            await this.#forget(account, id, ref);
            continue;
          }
          tag = sourceKey(point[sourceField]);
        }
        if (tag !== sourceTag) continue;
        await this.#erasePoint(account, id, ref);
        if ((await this.#refs(account))?.history) await this.#closeSlot(account, slotFor(id, { ...ref, sourceTag: tag }), id);
        await this.#forget(account, id, { ...ref, sourceTag: tag });
      }
      return !root?.history || this.#eraseHistory(account, 'a_' + sourceTag + '_');
    }
    async #erasePoint(account, id, ref) {
      const key = reportPath(id);
      const reporter = ref.role === 'reporter';
      const point = decodePoint(await this.store.update(key, raw => {
        const current = decodePoint(raw, id);
        if (!current) return empty; // Defeat a held first report write even when absent.
        if (current.state === 'closed') return raw;
        if ((reporter ? current.reporterId : current.authorId) !== account) throw corrupt();
        if (reporter && active(current) && !isDeepStrictEqual(ref, reporterRef(current.requestKey, current.reason))
          || !reporter && !sameRef(ref, authorRef(current))) throw corrupt();
        if (current.state === 'erasing') return raw;
        return { state: 'erasing', ...Object.fromEntries(actorFields.map(field => [field, current[field]])),
          reporterSlot: hash(current.requestKey), pendingHide: current.state === 'hiding' };
      }), id);
      if (!point || point.state !== 'closed' && point.state !== 'erasing') throw corrupt();
      // An unlinked reservation has no counterpart identity to erase. Its
      // tombstone prevents creation; a resumed writer retires its own refs.
      if (point.state === 'closed') return;
      await this.clearReceipt(point, id);
      const peer = reporter ? point.authorId : point.reporterId;
      const slot = reporter ? slotFor(id, authorRef(point)) : point.reporterSlot && 'r_' + point.reporterSlot;
      await this.#forget(peer, id, reporter ? 'author' : 'reporter', { fence: true, slot });
      if (!isDeepStrictEqual(await this.store.update(key, raw => isDeepStrictEqual(raw, empty) ? raw : empty), empty)) throw corrupt();
    }
  };
}

const IntroductionReportRepository = createBoundedPublicReportRepository({
  base: 'account-history/introduction-report', scope: 'public-introduction', sourceField: 'introductionId',
  idFor: reportIdFor, validId: introductionReportId, validSource: (id, owner) => introductionIdFor(owner) === id, fail: reportFailure,
});
export class PublicIntroductionReports extends IntroductionReportRepository {
  constructor(store) {
    const introductions = new PublicIntroductions({ store });
    super(store, (point, id) => introductions.clearModerationReceipt(point.introductionId, id, point.pendingHide ? point.publicationRevision : undefined),
      async (point, id) => (await introductions.read(point.introductionId))?.moderationReceipt === id);
  }
}
