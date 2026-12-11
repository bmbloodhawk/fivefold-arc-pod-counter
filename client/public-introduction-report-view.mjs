import { introductionReportReasons } from './public-introduction-report-request.mjs?v=1';

const unavailable = 'This introduction report is unavailable.';
const stateMessage = { hidden: 'Introduction hidden.', declined: 'Report declined.' };
const retired = error => ['INTRODUCTION_REPORT_AUTH', 'INTRODUCTION_REPORT_STALE', 'INTRODUCTION_AUTH', 'INTRODUCTION_STALE'].includes(error?.code);

export function mountIntroductionReport({ root, handle, source, reference, openIntroduction, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument, win = doc.defaultView;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const button = (label, action) => { const el = node('button', label); el.type = 'button'; el.addEventListener('click', action); return el; };
  const focus = el => { if (!doc.hidden) el?.focus({ preventScroll: true }); };
  const panel = node('section'), status = node('p'), body = node('div');
  panel.className = 'nearby-view';
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  if (source) {
    const heading = node('h3', 'Report introduction');
    heading.tabIndex = -1;
    panel.append(heading);
  }
  panel.append(status, body);
  root.append(panel);
  if (source) focus(panel.querySelector('h3'));

  let closed = false, available = false, loading = false, writing = false, confirming = false;
  let selectedReason, pending, report, publication, receipt, reader;
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  function back() {
    if (confirming && !writing && !pending) { confirming = false; render(); focus(body.querySelector('button')); }
    else if (canClose()) onBack?.();
    return true;
  }
  function canClose() {
    if (!writing && !pending) return true;
    status.textContent = writing ? 'Wait for the current action to finish.'
      : 'The action may have worked. Retry the same action or leave without checking.';
    focus(body.querySelector('button') ?? status);
    return false;
  }
  function close() {
    if (closed) return;
    closed = true; reader?.close(); handle.close();
    panel.remove();
  }
  function submissionForm() {
    const form = node('form'), group = node('fieldset');
    form.method = 'post'; form.action = '/api/community/introduction-reports/submit';
    group.append(node('legend', 'Reason (required)'));
    for (const [reason, title] of Object.entries(introductionReportReasons)) {
      const choice = node('input'), label = node('label');
      choice.type = 'radio'; choice.name = 'reason'; choice.value = reason; choice.required = true;
      choice.checked = reason === selectedReason;
      choice.addEventListener('change', () => { selectedReason = reason; });
      label.className = 'introduction-report-choice';
      label.append(choice, node('span', title));
      group.append(label);
    }
    const submit = node('button', 'Submit report');
    submit.type = 'submit';
    form.append(group, submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!Object.hasOwn(introductionReportReasons, selectedReason)) return;
      void write('submit', Object.freeze({ introductionId: source.introductionId, publicationRevision: source.publicationRevision,
        reason: selectedReason, requestId: win.crypto.randomUUID() }));
    });
    return form;
  }
  function decision(action) {
    void write('decide', Object.freeze({ reportId: reference.reportId, action, requestId: win.crypto.randomUUID() }));
  }
  function render() {
    body.replaceChildren();
    const actions = node('div'); actions.className = 'nearby-actions';
    if (writing) return;
    if (pending) {
      actions.append(button('Retry same action', () => void write(pending.operation, pending.input, true)),
        button('Leave without checking', () => { pending = null; onBack?.(); }));
    } else if (receipt && source) {
      const label = node('label', 'Report review link'), link = node('input');
      label.className = 'select-field'; link.type = 'url'; link.readOnly = true;
      link.value = win.location.origin + win.location.pathname + '#introduction-report=' + receipt.reportId;
      label.append(link); body.append(label);
    } else if (available && source) {
      body.append(submissionForm());
    } else if (report) {
      body.append(node('p', 'Reason'), node('p', introductionReportReasons[report.reason]));
      if (!stateMessage[report.state] && !loading) {
        if (publication) {
          const card = node('article'); card.className = 'nearby-card';
          const text = node('p', publication.introduction); text.className = 'pod-group-text';
          card.append(node('h4', publication.displayName), text);
          if (publication.locationLabel) {
            const location = node('p', publication.locationLabel); location.className = 'pod-group-text'; card.append(location);
          }
          body.append(card);
        } else body.append(node('p', 'The reported introduction is unavailable.'));
        if (confirming) {
          body.append(node('p', 'Hiding ends the reported publication and its current Follow links.'));
          const cancel = button('Cancel', back);
          actions.append(cancel, button('Confirm hide', () => decision('hide')));
        } else {
          if (publication) actions.append(button('Hide introduction', () => { confirming = true; render(); focus(body.querySelector('button')); }));
          actions.append(button('Decline report', () => decision('decline')));
        }
      }
    }
    if (!pending) {
      if (source) actions.append(button('Back to introduction', back));
      else if (available && !loading && !confirming && !receipt) actions.append(button('Refresh report', () => void load()));
    }
    if (actions.childElementCount) body.append(actions);
  }
  async function load() {
    if (!current() || !available || loading || writing || pending) return;
    report = publication = undefined;
    confirming = false; loading = true; status.textContent = 'Opening report…'; render();
    try {
      const data = await handle.detail(reference.reportId);
      if (!current()) return;
      report = data.report;
      status.textContent = stateMessage[report.state] ?? 'Checking the reported introduction…';
      render();
      if (report.state !== 'open') return;
      reader = openIntroduction();
      if (!await reader.opened || !current()) return;
      const { introduction } = await reader.read(report.introductionId);
      if (current() && reader.isCurrent() && introduction.publicationRevision === report.publicationRevision) publication = introduction;
    } catch (error) {
      if (!attached()) return;
      if (retired(error)) { close(); onUnavailable?.(); return; }
      if (!report) status.textContent = unavailable;
    } finally {
      reader?.close(); reader = undefined; loading = false;
      if (current()) {
        if (report?.state === 'open') status.textContent = '';
        render();
      }
    }
  }
  async function write(operation, input, retry = false) {
    if (!current() || writing || loading || pending && !retry) return;
    writing = true; confirming = false;
    status.textContent = operation === 'submit' ? 'Submitting report…' : 'Saving decision…';
    render();
    try {
      const data = await (retry ? handle.retry() : handle[operation](input));
      if (!current()) return;
      pending = null; receipt = data.report; report = publication = undefined;
      status.textContent = source ? 'Report submitted.' : stateMessage[receipt.state];
    } catch (error) {
      if (!attached()) return;
      if (retired(error)) { close(); onUnavailable?.(); return; }
      pending = error.code === 'INTRODUCTION_REPORT_UNKNOWN' ? { operation, input } : null;
      report = publication = undefined;
      if (source && !pending) available = false;
      status.textContent = error.message || unavailable;
    } finally { writing = false; if (current()) { render(); focus(status); } }
  }
  const ready = (async () => {
    try {
      available = !!await handle.opened;
      if (!current()) return;
      if (!available) { status.textContent = unavailable; render(); }
      else if (source) { status.textContent = ''; render(); }
      else await load();
    } catch (error) {
      if (!attached()) return;
      if (retired(error)) { close(); onUnavailable?.(); return; }
      status.textContent = unavailable; render();
    }
  })();
  status.textContent = 'Opening report…';
  return { ready, close, canClose, back };
}
