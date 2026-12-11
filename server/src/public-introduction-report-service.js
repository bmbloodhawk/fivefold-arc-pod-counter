import { isDeepStrictEqual } from 'node:util';
import { AccountHistory } from './account-history.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { PublicIntroductions, introductionAccount, introductionShape as exact } from './public-introductions.js';
import { PublicIntroductionReports, captureReview, captureSubmission, reportDecisionKey, reportExport,
  reportFailure as fail, reportIdFor } from './public-introduction-reports.js';

const missing = () => fail('UNAVAILABLE', 404), forbidden = () => fail('FORBIDDEN', 403), conflict = () => fail('CONFLICT', 409);
const isReport = point => point && !['closed', 'erasing'].includes(point.state);
const inReview = (point, source) => source.published && source.ownerId === point.authorId && source.revision === point.publicationRevision;
const publicRow = (id, point) => ({ introductionId: id, publicationRevision: point.revision, displayName: point.displayName,
  introduction: point.introduction, locationLabel: point.locationLabel });

class PublicIntroductionReportService {
  constructor(history, subjects, now) {
    this.history = history; this.subjects = subjects; this.now = now;
    this.authority = new ExistingAccountAuthority({ accountHistory: history });
    this.introductions = new PublicIntroductions({ store: history.store });
    this.reports = new PublicIntroductionReports(history.store);
  }
  allowsSubject(subject) { return this.subjects.has(subject); }
  async #run(subject, target, action) {
    if (!this.allowsSubject(subject)) throw forbidden();
    const result = await this.authority.run(subject, target, {}, async account => {
      if (account !== this.subjects.get(subject)) throw fail('TARGET_CHANGED', 409);
      return action(account);
    });
    const { data, release } = result.data;
    await release();
    return { accountId: result.accountId, data };
  }
  async #grant(account, captured) {
    if (await this.history.isAccountAvailable(account) !== true) throw forbidden();
    const grant = await this.reports.grant(account);
    if (grant === null || captured !== undefined && grant !== captured) throw forbidden();
    return grant;
  }
  async #point(id) {
    const point = await this.reports.read(id);
    if (!isReport(point)) throw missing();
    return point;
  }
  async #participants(id, point, retained = true) {
    if (!(await Promise.all([this.history.isAccountAvailable(point.reporterId), this.history.isAccountAvailable(point.authorId),
      this.reports.retained(id, point)])).every(value => value === true)) throw missing();
    if (retained && !isDeepStrictEqual(await this.#point(id), point)) throw conflict();
  }
  async #source(id, author) {
    const source = await this.introductions.read(id);
    if (source?.state !== 'active' || author !== undefined && source.ownerId !== author) throw missing();
    return source;
  }
  async #review(id, point, account, grant, source) {
    await this.#participants(id, point);
    const current = await this.#source(point.introductionId, point.authorId);
    if (source && !isDeepStrictEqual(current, source)) throw conflict();
    await this.#grant(account, grant);
  }
  submit(subject, target, value) {
    const input = captureSubmission(value);
    return this.#run(subject, target, async reporter => {
      const id = reportIdFor(reporter, input.introductionId, input.publicationRevision);
      let point = await this.reports.read(id);
      if (point) {
        if (!isReport(point)) {
          if (point.state === 'closed') await this.reports.retireSubmission(id, reporter, undefined, input);
          throw missing();
        }
        if (!this.reports.matchesSubmission(point, input)) throw conflict();
        return { data: { report: { reportId: id } }, release: async () => {
          await this.#participants(id, point);
          await this.#source(point.introductionId, point.authorId);
        } };
      }
      const source = await this.introductions.read(input.introductionId);
      if (source?.state !== 'active' || !source.published || await this.history.isAccountAvailable(source.ownerId) !== true) {
        await this.reports.retireSubmission(id, reporter, source?.ownerId, input);
        throw missing();
      }
      if (![...this.subjects.values()].includes(source.ownerId)) throw missing();
      if (source.ownerId === reporter) throw forbidden();
      if (source.revision !== input.publicationRevision) {
        await this.reports.retireSubmission(id, reporter, source.ownerId, input);
        throw conflict();
      }
      point = this.reports.submission(id, input, reporter, source.ownerId, this.now());
      const confirm = async retained => {
        await this.#participants(id, point, retained);
        if (!inReview(point, await this.#source(input.introductionId, source.ownerId))) {
          if (retained) throw conflict();
          throw fail('SOURCE_CHANGED', 409);
        }
      };
      try { point = await this.reports.create(id, point, () => confirm(false)); } catch (error) {
        if (error?.code === 'INTRODUCTION_REPORT_SOURCE_CHANGED') throw conflict();
        throw error;
      }
      return { data: { report: { reportId: id } }, release: () => confirm(true) };
    });
  }
  detail(subject, target, value) {
    const { reportId } = captureReview(value, false);
    return this.#run(subject, target, async account => {
      const grant = await this.#grant(account), point = await this.#point(reportId);
      const source = await this.#source(point.introductionId, point.authorId);
      const report = reportExport(reportId, point);
      if (point.state === 'hiding' && source.moderationReceipt === reportId) report.state = 'hidden';
      report.introduction = inReview(point, source) ? publicRow(point.introductionId, source) : null;
      return { data: { report }, release: async () => {
        await this.#review(reportId, point, account, grant, source);
        // The observed grant can outlast withdrawal or account erasure.
        // Reconfirm the report and exact source after that independent read.
        await this.#participants(reportId, point);
        if (!isDeepStrictEqual(await this.#source(point.introductionId, point.authorId), source)) throw conflict();
      } };
    });
  }
  decide(subject, target, value) {
    const { reportId, action, requestId } = captureReview(value, true);
    return this.#run(subject, target, async account => {
      const grant = await this.#grant(account), key = reportDecisionKey(account, action, requestId);
      let point = await this.#point(reportId);
      const source = await this.#source(point.introductionId, point.authorId);
      const applies = inReview(point, source), marked = source.moderationReceipt === reportId;
      const confirm = () => this.#review(reportId, point, account, grant, source);
      await confirm();
      if (['hidden', 'declined'].includes(point.state)) {
        if (point.decisionKey !== key) throw conflict();
      } else if (action === 'decline') {
        if (marked || point.state === 'hiding' && applies) throw conflict();
        point = await this.reports.transition(reportId, point, 'declined', key, confirm);
      } else {
        if (!marked) {
          if (!applies || source.moderationReceipt || point.state === 'hiding' && point.decisionKey !== key) throw conflict();
          if (point.state === 'open') point = await this.reports.transition(reportId, point, 'hiding', key, confirm);
          try {
            await this.introductions.hide(point.introductionId, source, reportId, confirm);
          } catch (error) {
            if (error?.code === 'INTRODUCTION_CONFLICT') throw conflict();
            if (error?.code?.startsWith('INTRODUCTION_REPORT_')) throw error;
            throw fail('SAVE_UNKNOWN');
          }
        } else if (point.state !== 'hiding') throw conflict();
        // A current grant can acknowledge a Hide already applied by a different
        // reviewer. Keep the original intent receipt and issue no source write.
        const finish = async () => {
          await this.#participants(reportId, point);
          if ((await this.#source(point.introductionId, point.authorId)).moderationReceipt !== reportId) throw conflict();
          await this.#grant(account, grant);
        };
        await finish();
        point = await this.reports.transition(reportId, point, 'hidden', point.decisionKey, finish);
      }
      if (point.state === 'hidden') await this.introductions.clearModerationReceipt(point.introductionId, reportId);
      return { data: { report: { reportId, state: point.state } }, release: () => this.#review(reportId, point, account, grant) };
    });
  }
}

export function createPublicIntroductionReportService({ appEnv, manifest, accountHistory, publicIntroductions, now = Date.now } = {}) {
  if (appEnv !== 'test' || !exact(manifest, ['accounts']) || !Array.isArray(manifest.accounts)
    || manifest.accounts.length < 1 || manifest.accounts.length > 50) return null;
  if (!(accountHistory instanceof AccountHistory) || typeof publicIntroductions?.allowsPair !== 'function'
    || typeof accountHistory.store?.read !== 'function' || typeof accountHistory.store?.update !== 'function') return null;
  const subjects = new Map(), accounts = new Set();
  for (const pair of manifest.accounts) {
    if (!exact(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !introductionAccount(pair.accountId)
      || subjects.has(pair.providerSubject) || accounts.has(pair.accountId) || !publicIntroductions.allowsPair(pair.providerSubject, pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  return new PublicIntroductionReportService(accountHistory, subjects, now);
}
