import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { scopePath } from './competitions.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { createBoundedPublicReportRepository, reportDecisionKey } from './public-introduction-reports.js';
import { comePlayAccount, comePlayHiddenBy, comePlayId, comePlayReportId, comePlayRevision, comePlayShape as exact } from './public-come-play.js';

const fail = (suffix, status = 503) =>
  Object.assign(new Error('Public announcement report is unavailable.'), { code: 'COME_PLAY_REPORT_' + suffix, status });
const invalid = () => fail('INPUT', 400), forbidden = () => fail('FORBIDDEN', 403), missing = () => fail('UNAVAILABLE', 404), conflict = () => fail('CONFLICT', 409);
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const reportIdFor = (reporter, card, revision) => 'come_play_report_' + digest([reporter, card, revision]);
const active = point => point && !['closed', 'erasing'].includes(point.state);
const reportExport = (reportId, point) => ({ reportId, comePlayId: point.comePlayId, publicationRevision: point.publicationRevision,
  reason: point.reason, submittedAt: point.submittedAt, state: point.state === 'hiding' ? 'open' : point.state });
const ComePlayReportRepository = createBoundedPublicReportRepository({
  base: 'account-history/come-play-report', scope: 'public-come-play', sourceField: 'comePlayId',
  idFor: reportIdFor, validId: comePlayReportId, validSource: comePlayId, fail, sourceKey: digest,
});
export const createComePlayReportRepository = (store, registry) => new ComePlayReportRepository(store, (point, reportId) =>
  registry.settlePublicComePlayReport(point.comePlayId, point.authorId, reportId, point.publicationRevision, point.pendingHide),
  async (point, id) => comePlayHiddenBy(await registry.readPublicComePlay(point.comePlayId), id, point.publicationRevision),
  async point => {
    const card = await registry.readPublicComePlay(point.comePlayId);
    if (!card || card.state === 'closed') return false;
    const path = scopePath('pod', card.reference.podId).slice(0, -5);
    const deleted = await registry.store.read(path + '/deleted.json');
    if (deleted !== null && typeof deleted !== 'boolean') throw fail('STORAGE');
    return deleted !== true;
  });

function captureSubmission(input) {
  if (!exact(input, ['comePlayId', 'publicationRevision', 'reason', 'requestId']) || !comePlayId(input.comePlayId)
    || !comePlayRevision(input.publicationRevision) || input.publicationRevision < 1 || !requestId(input.requestId)
    || !['spam', 'harassment', 'other'].includes(input.reason)) throw invalid();
  return structuredClone(input);
}
function captureReview(input, decide) {
  const finishing = decide && input?.action === 'finish-hide';
  if (!exact(input, ['reportId', ...(finishing ? ['action'] : decide ? ['action', 'requestId'] : [])]) || !comePlayReportId(input.reportId)
    || decide && !finishing && (!['decline', 'hide'].includes(input.action) || !requestId(input.requestId))) throw invalid();
  return structuredClone(input);
}

class ComePlayReports {
  constructor({ accountHistory, registry, publications, reports, pairs, guests, now }) {
    this.history = accountHistory; this.registry = registry; this.publications = publications; this.reports = reports;
    this.pairs = pairs; this.guests = guests; this.now = now; this.authority = new ExistingAccountAuthority({ accountHistory });
  }
  allowsSubject(subject) { return this.pairs.has(subject); }
  async #run(subject, target, action, reporting = false) {
    const guest = !this.allowsSubject(subject);
    if (guest && !(reporting && this.guests?.enabled)) throw forbidden();
    const result = await this.authority.run(subject, target, {}, account => {
      if (guest ? !this.guests.accepts(subject, account) : account !== this.pairs.get(subject)) throw conflict();
      return action(account);
    });
    await result.data.release();
    return { accountId: result.accountId, data: result.data.data };
  }
  async confirmReview(id, point) {
    await this.#participants(id, point);
  }
  async #participants(id, point, retained = true) {
    if (!(await Promise.all([this.history.isAccountAvailable(point.reporterId), this.history.isAccountAvailable(point.authorId),
      retained ? this.reports.retained(id, point) : true])).every(value => value === true)) throw missing();
    if (retained && !isDeepStrictEqual(await this.reports.read(id), point)) throw conflict();
  }
  async #grant(account, captured) {
    if (await this.history.isAccountAvailable(account) !== true) throw forbidden();
    const current = await this.reports.grant(account);
    if (current === null || captured !== undefined && current !== captured) throw forbidden();
    return current;
  }
  async #currentCard(viewer, point) {
    try { return await this.publications.reportableCard(viewer, point); }
    catch (cause) { if ([403, 404, 409].includes(cause?.status)) throw missing(); throw cause; }
  }
  async #hasCurrentCard(viewer, point) {
    try { await this.#currentCard(viewer, point); return true; }
    catch (cause) { if (cause?.status === 404) return false; throw cause; }
  }
  context(subject, target, input) {
    if (!exact(input, ['comePlayId']) || !comePlayId(input.comePlayId)) throw invalid();
    return this.#run(subject, target, async viewer => {
      const point = await this.registry.readPublicComePlay(input.comePlayId);
      const card = await this.#currentCard(viewer, point);
      return { data: { card, publicationRevision: point.revision, canReport: viewer !== point.reference.ownerId },
        release: () => this.#currentCard(viewer, point) };
    }, true);
  }
  submit(subject, target, value) {
    const input = captureSubmission(value), { comePlayId: id, publicationRevision } = input;
    return this.#run(subject, target, async reporter => {
      const reportId = reportIdFor(reporter, id, publicationRevision);
      let point = await this.reports.read(reportId);
      if (point) {
        if (!active(point)) {
          if (point.state === 'closed') await this.reports.retireSubmission(reportId, reporter, undefined, input);
          throw missing();
        }
        if (!this.reports.matchesSubmission(point, input)) throw conflict();
        return { data: { report: { reportId } }, release: () => this.#participants(reportId, point) };
      }
      const source = await this.registry.readPublicComePlay(id), author = source?.reference?.ownerId;
      if (author === reporter) throw forbidden();
      const verifySource = async () => {
        if (source?.state !== 'active' || !source.published) throw missing();
        if (source?.revision !== publicationRevision) throw conflict();
        await this.#currentCard(reporter, source);
      };
      try { await verifySource(); }
      catch (cause) {
        if ([404, 409].includes(cause?.status)) await this.reports.retireSubmission(reportId, reporter, author, input);
        throw cause;
      }
      point = this.reports.submission(reportId, input, reporter, author, this.now());
      const check = async retained => {
        await this.#participants(reportId, point, retained);
        try { await verifySource(); }
        catch (cause) { if (!retained && [404, 409].includes(cause?.status)) throw fail('SOURCE_CHANGED', 409); throw cause; }
      };
      try { point = await this.reports.create(reportId, point, () => check(false), verifySource); }
      catch (cause) { if (cause?.code === 'COME_PLAY_REPORT_SOURCE_CHANGED') throw conflict(); throw cause; }
      return { data: { report: { reportId } }, release: () => check(true) };
    }, true);
  }
  detail(subject, target, value) {
    const { reportId } = captureReview(value);
    return this.#run(subject, target, async account => {
      const grant = await this.#grant(account), point = await this.reports.read(reportId);
      if (!active(point)) throw missing();
      const report = reportExport(reportId, point);
      if (point.state === 'hiding' || point.state === 'hidden') {
        const source = await this.registry.readPublicComePlay(point.comePlayId);
        if (source?.reference?.ownerId === point.authorId && (comePlayHiddenBy(source, reportId, point.publicationRevision)
          || point.state === 'hiding' && source.published && source.revision === point.publicationRevision
          && await this.#hasCurrentCard(account, source))) report.canFinishHide = true;
      }
      // Report metadata and public card projection have separate releases.
      return { data: { report }, release: async () => { await this.#participants(reportId, point); await this.#grant(account, grant); } };
    });
  }
  decide(subject, target, value) {
    const { reportId, action, requestId: intent } = captureReview(value, true);
    return this.#run(subject, target, async account => {
      const grant = await this.#grant(account), finishing = action === 'finish-hide';
      let point = await this.reports.read(reportId);
      if (!active(point)) throw missing();
      if (finishing && !['hiding', 'hidden'].includes(point.state)) throw conflict();
      const key = finishing ? point.decisionKey : reportDecisionKey(account, action, intent);
      const id = point.comePlayId, revision = point.publicationRevision, author = point.authorId;
      let source = await this.registry.readPublicComePlay(id);
      if (source?.state === 'active' && source.reference.ownerId !== author) throw conflict();
      const samePublication = source?.published === true && source.revision === revision;
      const marked = comePlayHiddenBy(source, reportId, revision);
      const release = async () => { await this.#participants(reportId, point); await this.#grant(account, grant); };
      const exactSource = async () => {
        await this.#participants(reportId, point);
        if (!isDeepStrictEqual(await this.registry.readPublicComePlay(id), source)) throw conflict();
        await this.#grant(account, grant);
      };
      await release();
      if (['hidden', 'declined'].includes(point.state)) {
        if (point.decisionKey !== key) throw conflict();
      } else if (action === 'decline') {
        if (marked) throw conflict();
        if (point.state === 'hiding' && samePublication) {
          const confirmStale = async () => {
            await this.#participants(reportId, point);
            if (await this.#hasCurrentCard(account, source)) throw conflict();
            await this.#grant(account, grant);
          };
          await confirmStale();
          // Retire this revision before declining. An earlier Hide already at the
          // publication CAS must either win with its marker or fail against this fence.
          if (source.revision < Number.MAX_SAFE_INTEGER) {
            try { source = await this.registry.fenceStalePublicComePlayReport(id, source, confirmStale); }
            catch (cause) {
              if (cause?.code?.startsWith('COME_PLAY_REPORT_')) throw cause;
              if (cause?.status === 409) throw conflict();
              throw fail('SAVE_UNKNOWN');
            }
          }
        }
        point = await this.reports.transition(reportId, point, 'declined', key, exactSource);
      } else {
        if (!marked) {
          if (!samePublication || point.state === 'hiding' && point.decisionKey !== key) throw conflict();
          const confirm = async () => {
            await this.#participants(reportId, point);
            try { await this.#currentCard(account, source); }
            catch (cause) { if (cause?.status === 404) throw conflict(); throw cause; }
            await this.#grant(account, grant);
          };
          await confirm();
          if (point.state === 'open') point = await this.reports.transition(reportId, point, 'hiding', key, confirm);
          try { await this.registry.hidePublicComePlay(id, source, reportId, confirm); }
          catch (cause) {
            if (cause?.code?.startsWith('COME_PLAY_REPORT_')) throw cause;
            if ([403, 404, 409].includes(cause?.status)) throw conflict();
            throw fail('SAVE_UNKNOWN');
          }
        } else if (point.state !== 'hiding') throw conflict();
        const finish = async () => {
          await this.#participants(reportId, point);
          if (!comePlayHiddenBy(await this.registry.readPublicComePlay(id), reportId, revision)) throw conflict();
          await this.#grant(account, grant);
        };
        await finish();
        point = await this.reports.transition(reportId, point, 'hidden', point.decisionKey, finish);
      }
      if (point.state === 'hidden') await this.registry.settlePublicComePlayReport(id, author, reportId, revision);
      return { data: { report: { reportId, state: point.state } }, release };
    });
  }
}

export function createComePlayReportService({ appEnv, cohortOnly = false, guests, manifest, accountHistory, registry, publications, reports, now = Date.now }) {
  if (appEnv !== 'test' && (appEnv !== 'staging' || cohortOnly !== true) || !reports || !publications || !exact(manifest, ['accounts'])
    || !Array.isArray(manifest.accounts) || !manifest.accounts.length || manifest.accounts.length > 50) return null;
  const pairs = new Map(), accounts = new Set();
  for (const pair of manifest.accounts) {
    if (!exact(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !comePlayAccount(pair.accountId)
      || pairs.has(pair.providerSubject) || accounts.has(pair.accountId) || !publications.allowsPair(pair.providerSubject, pair.accountId)) return null;
    pairs.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  return new ComePlayReports({ accountHistory, registry, publications, reports, pairs, guests, now });
}
