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

export function createBoundedPublicReportRepository({ base, scope, sourceField, idFor, validId, validSource, fail, sourceBinding }) {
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
    const expected = erasing ? ['state', ...actorFields, 'pendingHide']
      : ['state', ...actorFields, 'reason', 'submittedAt', 'requestKey', ...(decided ? ['decisionKey'] : [])];
    if (!exact(raw, expected)) throw corrupt();
    if (sourceBinding) {
      try { raw = { ...raw, sourceBinding: sourceBinding.capture(raw.sourceBinding, raw.authorId) }; }
      catch { throw corrupt(); }
    }
    const validActors = point => introductionAccount(point.reporterId) && introductionAccount(point.authorId)
      && point.reporterId !== point.authorId && validSource(point[sourceField], point.authorId)
      && positive(point.publicationRevision) && idFor(point.reporterId, point[sourceField], point.publicationRevision) === id;
    if (erasing) {
      if (!validActors(raw) || typeof raw.pendingHide !== 'boolean') throw corrupt();
      return raw;
    }
    if (raw.state !== 'open' && !decided || !validActors(raw)
      || !reason(raw.reason) || !stamp(raw.submittedAt) || !hex(raw.requestKey) || decided && !hex(raw.decisionKey)) throw corrupt();
    return raw;
  }
  const active = point => point && !['erasing', 'closed'].includes(point.state);
  const plain = value => value && [Object.prototype, null].includes(Object.getPrototypeOf(value));
  const records = row => row?.reports ?? {};
  function decodeReferences(raw) {
    if (raw === null || isDeepStrictEqual(raw, empty)) return raw;
    const hasRows = Object.hasOwn(raw ?? {}, 'reports');
    if (!exact(raw, ['state', 'generation', ...(hasRows ? ['reports'] : [])]) || !['active', 'closing'].includes(raw.state)
      || !positive(raw.generation) || hasRows && !plain(raw.reports)) throw corrupt();
    const rows = Object.entries(records(raw));
    if (rows.length > maxReferences || !rows.every(([id, ref]) => validId(id)
      && (exact(ref, ['role', ...(sourceBinding ? ['sourceTag'] : [])]) && ref.role === 'author' && (!sourceBinding || hex(ref.sourceTag))
        || exact(ref, ['role', 'requestKey', 'intentKey']) && ref.role === 'reporter' && hex(ref.requestKey) && hex(ref.intentKey)))) throw corrupt();
    return raw;
  }
  function nextReferences(current, state, reports) {
    const generation = (current?.generation ?? 0) + 1;
    if (!positive(generation)) throw corrupt();
    return { state, generation, ...(Object.keys(reports).length ? { reports } : {}) };
  }
  const reporterRef = (requestKey, reason) => ({ role: 'reporter', requestKey, intentKey: hash([requestKey, reason]) });
  const authorRef = point => ({ role: 'author', ...(sourceBinding ? { sourceTag: sourceBinding.tag(point.sourceBinding) } : {}) });
  const reportRefs = (id, point) => [[point.reporterId, id, reporterRef(point.requestKey, point.reason)], [point.authorId, id, authorRef(point)]];

  return class {
    constructor(store, clearReceipt) { this.store = store; this.clearReceipt = clearReceipt; }
    async grant(account) {
      const raw = await this.store.read(accountPath(account, 'grants'));
      return exact(raw, ['scope', 'revision', 'active']) && raw.scope === scope && raw.active === true && positive(raw.revision)
        ? raw.revision : null;
    }
    async read(id) { return decodePoint(await this.store.read(reportPath(id)), id); }
    async #refs(account) { return decodeReferences(await this.store.read(accountPath(account, 'refs'))); }
    async #register(account, id, ref, beforeWrite) {
      const add = () => this.store.update(accountPath(account, 'refs'), raw => {
        const current = decodeReferences(raw);
        if (current && current.state !== 'active') throw unavailable();
        const reports = records(current), old = reports[id];
        if (old) {
          if (!isDeepStrictEqual(old, ref)) throw conflict();
          return raw;
        }
        if (ref.role === 'reporter' && Object.values(reports).some(row => row.requestKey === ref.requestKey)) throw conflict();
        if (Object.keys(reports).length >= maxReferences) throw fail('LIMIT', 409);
        return nextReferences(current, 'active', { ...reports, [id]: ref });
      }, { beforeWrite });
      try { await add(); } catch (error) {
        if (error?.code !== fail('LIMIT').code || !await this.#reclaimClosed(account)) throw error;
        await add();
      }
    }
    async #reclaimClosed(account) {
      const root = await this.#refs(account);
      if (root?.state !== 'active') return false;
      // Only consult these unique indexes when their fixed cap is reached. An
      // absent point could still belong to a recoverable in-flight submission.
      const closed = (await Promise.all(Object.entries(records(root)).map(async ([id, ref]) =>
        (await this.read(id))?.state === 'closed' ? [id, ref] : null))).filter(Boolean);
      if (!closed.length) return false;
      await this.store.update(accountPath(account, 'refs'), raw => {
        const current = decodeReferences(raw);
        if (current?.state !== 'active') return raw;
        const reports = { ...records(current) };
        for (const [id, ref] of closed) if (isDeepStrictEqual(reports[id], ref)) delete reports[id];
        return nextReferences(current, 'active', reports);
      });
      return true;
    }
    async #hasRef(account, id, ref) {
      const root = await this.#refs(account);
      return root?.state === 'active' && isDeepStrictEqual(records(root)[id], ref);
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
      if (await this.#hasRef(reporter, id, ref)) await this.#retireUnaccepted(id, [reporter, id, ref], author && [author, id, authorRef({ sourceBinding: binding })]);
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
      });
      try {
        await this.#register(...author, async () => {
          if (!await this.#hasRef(...reporter)) throw unavailable();
          if (confirmSource) await confirmSource();
        });
        const saved = await this.store.update(reportPath(id), raw => {
          const current = decodePoint(raw, id);
          if (current && !active(current)) throw unavailable();
          if (current && (current.requestKey !== point.requestKey || current.reason !== point.reason
            || sourceBinding && !isDeepStrictEqual(current.sourceBinding, point.sourceBinding))) throw conflict();
          return current ? raw : point;
        }, { beforeWrite: confirm });
        return decodePoint(saved, id);
      } catch (error) {
        // A definitive failure to enroll the pair must not fill a surviving
        // account's cap. Keep reservations after an uncertain native write.
        if ([fail('UNAVAILABLE').code, fail('LIMIT').code, fail('SOURCE_CHANGED').code].includes(error?.code))
          await this.#retireUnaccepted(id, reporter, author);
        throw error;
      }
    }
    async transition(id, previous, state, decisionKey, beforeWrite) {
      const next = { ...previous, state, decisionKey };
      const saved = await this.store.update(reportPath(id), raw => {
        const current = decodePoint(raw, id);
        if (!active(current)) throw unavailable();
        if (isDeepStrictEqual(current, next)) return raw;
        if (!isDeepStrictEqual(current, previous)) throw conflict();
        return next;
      }, { beforeWrite });
      return decodePoint(saved, id);
    }
    async export(account, retainSource) {
      const root = await this.#refs(account);
      if (root?.state !== 'active') return [];
      const owned = Object.entries(records(root)).filter(([, ref]) => ref.role === 'reporter');
      const entries = await Promise.all(owned.map(async ([id, ref]) => {
        const point = await this.read(id);
        if (!active(point)) return null;
        if (point.reporterId !== account || !isDeepStrictEqual(ref, reporterRef(point.requestKey, point.reason))) throw corrupt();
        if (retainSource && !await retainSource(point)) return null;
        return projectReport(sourceField, id, point);
      }));
      return isDeepStrictEqual(await this.#refs(account), root) ? entries.filter(Boolean) : [];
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
          || !isDeepStrictEqual(ref, authorRef(point))) return null;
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
    async #forget(account, id, wanted, fence = false) {
      let expected;
      const saved = await this.store.update(accountPath(account, 'refs'), raw => {
        expected = raw;
        const current = decodeReferences(raw);
        if (current && current.state !== 'active') return raw;
        const ref = records(current)[id];
        if (ref && !(typeof wanted === 'string' ? ref.role === wanted : isDeepStrictEqual(ref, wanted))) {
          if (fence) throw corrupt();
          return raw;
        }
        if (!ref && !fence) return raw;
        const reports = { ...records(current) }; delete reports[id];
        // A durable generation change makes a held peer CAS with an old tag
        // retry even when this reference had yet to arrive.
        expected = nextReferences(current, 'active', reports);
        return expected;
      });
      if (!isDeepStrictEqual(saved, expected)) throw corrupt();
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
      for (const [id, ref] of Object.entries(records(root))) await this.#erasePoint(account, id, ref);
      if (!isDeepStrictEqual(await this.store.update(path, () => empty), empty)) throw corrupt();
    }
    async eraseSource(account, sourceTag) {
      if (!sourceBinding || !hex(sourceTag)) throw invalid();
      // Invalidate a held author-reference PUT, even if no reference for
      // this source has reached storage yet. A CAS retry rechecks the source.
      const root = decodeReferences(await this.store.update(accountPath(account, 'refs'), raw => {
        const current = decodeReferences(raw);
        return !current || current.state === 'active' ? nextReferences(current, 'active', records(current)) : raw;
      }));
      for (const [id, ref] of Object.entries(records(root))) {
        if (ref.role !== 'author' || ref.sourceTag !== sourceTag) continue;
        await this.#erasePoint(account, id, ref);
        await this.#forget(account, id, ref);
      }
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
          || !reporter && !isDeepStrictEqual(ref, authorRef(current))) throw corrupt();
        if (current.state === 'erasing') return raw;
        return { state: 'erasing', ...Object.fromEntries(actorFields.map(field => [field, current[field]])), pendingHide: current.state === 'hiding' };
      }), id);
      if (!point || point.state !== 'closed' && point.state !== 'erasing') throw corrupt();
      // An unlinked reservation has no counterpart identity to erase. Its
      // tombstone prevents creation; a resumed writer retires its own refs.
      if (point.state === 'closed') return;
      await this.clearReceipt(point, id);
      await this.#forget(reporter ? point.authorId : point.reporterId, id, reporter ? 'author' : 'reporter', true);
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
    super(store, (point, id) => introductions.clearModerationReceipt(point.introductionId, id, point.pendingHide ? point.publicationRevision : undefined));
  }
}
