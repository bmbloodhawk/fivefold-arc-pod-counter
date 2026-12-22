import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { exact, friendId, hex } from './community-friendship-store.js';
import { actorKey, messageConflict as conflict, messageError, messageGrantKey, messageReason,
  PersonalMessageStore } from './community-personal-messages-store.js';
import { watchPendingRead } from './pending-read.js';

const invalid = () => messageError('INPUT', 400);
const forbidden = () => messageError('FORBIDDEN', 403);
const validRequest = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const validId = value => typeof value === 'string' && /^message_report_[a-f0-9]{64}$/.test(value);

export class CommunityMessageReports {
  constructor(discovery, now = Date.now) {
    this.discovery = discovery;
    this.store = discovery.history.store;
    this.messages = new PersonalMessageStore(this.store);
    this.reports = this.messages.reports;
    this.now = now;
  }
  async #run(subject, target, review, operation, watchAccess) {
    const { authority } = this.discovery;
    if (!this.discovery.allowsSubject(subject)) throw forbidden();
    const guards = [];
    const watch = (keys, live = true) => {
      guards.push(watchPendingRead(this.store, keys));
      if (live) watchAccess?.(this.store, keys);
    };
    let grant, reviewParties;
    try {
      const result = await authority.run(subject, target, {}, async account => {
        if (!this.discovery.allowsPair(subject, account)) throw forbidden();
        watch([account, ...(review ? [messageGrantKey(account)] : [])]);
        if (review && (grant = await this.reports.grant(account)) === null) throw forbidden();
        const confirm = async () => {
          await authority.confirm(subject, account);
          if (review && await this.reports.grant(account) !== grant) throw forbidden();
        };
        return operation({ account, watch, confirm, checkBeforeRelease: parties => { reviewParties = parties; } });
      });
      // Another worker can add a block while the selected message and its
      // report are loading. Recheck just the two parties after account checks.
      if (reviewParties && (await this.discovery.blocks.blockedAmong(result.accountId, reviewParties)).length) throw conflict();
      if (review && await this.reports.grant(result.accountId) !== grant) throw forbidden();
      return result;
    } finally { if (guards.map(finish => finish()).some(Boolean)) throw conflict(); }
  }
  async ['message-reviewer'](subject, target, body) {
    if (!exact(body, [])) throw invalid();
    return this.#run(subject, target, false, async ({ account }) => ({ reviewer: await this.reports.grant(account) !== null }));
  }

  // A retained conversation survives loss of contact permission. Neither a
  // block between participants nor an unmatch should prevent reporting.
  async #retained(reporter, author) {
    const { history } = this.discovery;
    if (!(await Promise.all([history.isAccountAvailable(reporter), history.isAccountAvailable(author),
      this.messages.retained(reporter, author)])).every(value => value === true)) throw conflict();
  }
  async #source(reporter, author, messageId, watch) {
    watch([reporter, author]);
    await this.#retained(reporter, author);
    // Only guard the transcript during lookup. Later unrelated messages must
    // not announce activity to a reviewer with an already-open snapshot.
    const history = await this.messages.history(reporter, author, keys => watch(keys, false));
    const item = history.find(row => !row.mine && row.messageId === messageId);
    if (!item) throw conflict();
    return { text: item.text, createdAt: item.createdAt };
  }
  async ['message-report'](subject, target, body) {
    if (!exact(body, ['friendId', 'messageId', 'reason', 'requestId']) || !hex(body.friendId)
      || !hex(body.messageId) || !messageReason(body.reason) || !validRequest(body.requestId)) throw invalid();
    const input = { ...body };
    return this.#run(subject, target, false, async ({ account, watch, confirm }) => {
      const author = [...this.discovery.manifest.accounts].find(id => id !== account && friendId(account, id) === input.friendId);
      if (!author) throw conflict();
      await this.#source(account, author, input.messageId, watch);
      await this.reports.submit(account, author, input, this.now(), async () => {
        await this.#retained(account, author);
        await confirm();
      });
      return { saved: true };
    });
  }

  // At most 50 pilot accounts, each with at most 128 report references.
  // Never enumerate conversations to populate or search the queue.
  async #references({ account, watch }, selected) {
    const { manifest, blocks, history } = this.discovery;
    const peers = new Map([...manifest.accounts].filter(id => id !== account).map(id => [actorKey(id), id]));
    const rows = [], parties = new Set();
    for (const reporter of peers.values()) {
      const reports = await this.reports.read(reporter, selected ? undefined : watch);
      for (const [reportId, item] of reports) {
        const author = peers.get(item.peer);
        if (!author || (selected ? reportId !== selected : item.decision)) continue;
        rows.push({ reporter, author, reportId, item });
        parties.add(reporter);
        parties.add(author);
      }
      if (selected && rows.length) break;
    }
    if (!rows.length) return [];
    const ids = [...parties];
    watch(ids.flatMap(id => [id, digest(account + ':' + id), digest(id + ':' + account)]));
    const denied = new Set(await blocks.blockedAmong(account, ids));
    await Promise.all(ids.map(async id => { if (await history.isAccountAvailable(id) !== true) denied.add(id); }));
    return rows.filter(row => !denied.has(row.reporter) && !denied.has(row.author));
  }
  async ['message-queue'](subject, target, body) {
    if (!exact(body, ['offset']) || !Number.isSafeInteger(body.offset) || body.offset < 0 || body.offset > 6396
      || body.offset % 6) throw invalid();
    const { offset } = body;
    return this.#run(subject, target, true, async scope => {
      const rows = await this.#references(scope);
      rows.sort((a, b) => a.item.submittedAt - b.item.submittedAt || a.reportId.localeCompare(b.reportId));
      const items = rows.slice(offset, offset + 6).map(({ reportId, item }) => ({ reportId, reason: item.reason }));
      return { items, more: rows.length > offset + 6 };
    });
  }
  async ['message-review'](subject, target, body, watchAccess) {
    if (!exact(body, ['reportId']) || !validId(body.reportId)) throw invalid();
    const { reportId } = body;
    return this.#run(subject, target, true, async scope => {
      scope.watch([reportId]);
      const [row] = await this.#references(scope, reportId);
      if (!row || row.item.decision) throw conflict();
      const item = await this.#source(row.reporter, row.author, row.item.messageId, scope.watch);
      const current = (await this.reports.read(row.reporter)).find(([id]) => id === reportId);
      if (!isDeepStrictEqual(current?.[1], row.item)) throw conflict();
      scope.checkBeforeRelease([row.reporter, row.author]);
      return { reportId, reason: row.item.reason, item };
    }, watchAccess);
  }
  async ['message-reviewed'](subject, target, body) {
    if (!exact(body, ['reportId', 'requestId']) || !validId(body.reportId) || !validRequest(body.requestId)) throw invalid();
    const { reportId, requestId } = body;
    return this.#run(subject, target, true, async scope => {
      const [row] = await this.#references(scope, reportId);
      if (!row) throw conflict();
      const { reporter, author, item } = row;
      await this.#source(reporter, author, item.messageId, scope.watch);
      await this.reports.acknowledge(reporter, reportId, item, digest([scope.account, requestId]), async () => {
        if ((await this.discovery.blocks.blockedAmong(scope.account, [reporter, author])).length) throw forbidden();
        await this.#retained(reporter, author);
        await scope.confirm();
      });
      return { state: 'reviewed' };
    });
  }
}
