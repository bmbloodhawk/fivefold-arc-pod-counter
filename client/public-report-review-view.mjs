import { introductionReportReasons } from './public-introduction-report-request.mjs?v=15';

const titles = { introduction: 'Introductions', 'come-play': 'Come Play', 'nearby-player': 'Nearby players', 'nearby-pod': 'Nearby Pods' };

export function mountPublicReportReview({ root, handle, reviewers, isCurrent, onBack, onUnavailable }) {
  const doc = root.ownerDocument;
  const node = (tag, text) => {
    const el = doc.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const button = (text, action) => {
    const el = node('button', text);
    el.type = 'button'; el.addEventListener('click', action); return el;
  };
  const panel = node('section'), detail = node('div'), label = node('label', 'Report type');
  const scope = node('select'), status = node('p', 'Checking review access…'), rows = node('div'), actions = node('div');
  panel.className = 'nearby-view'; rows.className = 'nearby-cards'; actions.className = 'nearby-actions';
  label.className = 'select-field'; label.hidden = true; label.append(scope);
  status.setAttribute('role', 'status'); status.tabIndex = -1;
  panel.append(label, status, rows, actions); root.append(panel, detail);
  let closed = false, busy = false, opened, offset = 0;
  const current = () => !closed && isCurrent() && handle.isCurrent();
  function close() {
    if (closed) return;
    closed = true; opened?.close(); handle.close(); panel.remove(); detail.remove();
    doc.removeEventListener('visibilitychange', visibility);
  }
  function unavailable() { if (!closed && isCurrent()) { close(); onUnavailable(); } }
  function visibility() {
    if (doc.hidden && opened?.canClose() !== false) unavailable();
  }
  function show(reportId) {
    if (!current() || busy || opened) return;
    const selected = scope.value;
    panel.hidden = true; rows.replaceChildren();
    const restore = () => {
      if (!current()) return;
      opened?.close(); opened = undefined; panel.hidden = false;
      void list(offset, reportId);
    };
    try {
      opened = reviewers[selected]({ root: detail, reference: { reportId }, isCurrent: () => current() && panel.hidden,
        onBack: restore, onUnavailable: restore });
    } catch { restore(); }
  }
  async function list(start, restoreId) {
    if (!current() || busy || opened) return;
    busy = true; scope.disabled = true; rows.replaceChildren(); actions.replaceChildren();
    status.textContent = 'Checking pending reports…';
    try {
      const page = await handle.list(scope.value, start);
      if (!current()) return;
      offset = start;
      status.textContent = page.items.length ? 'Pending reports' : offset || page.more
        ? 'No pending reports on this page.' : 'No pending reports of this type.';
      let focus;
      for (const item of page.items) {
        const date = new Date(item.submittedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        const card = node('article'), open = button('Review report', () => show(item.reportId));
        card.className = 'nearby-card';
        card.append(node('h4', introductionReportReasons[item.reason]), node('p', date));
        if (item.pendingHide) card.append(node('p', 'Hide pending'));
        card.append(open); rows.append(card);
        if (item.reportId === restoreId) focus = open;
      }
      if (offset) actions.append(button('Previous page', () => void list(offset - 6)));
      if (page.more) actions.append(button('Next page', () => void list(offset + 6)));
      actions.append(button('Refresh reports', () => void list(offset)));
      if (!doc.hidden) (focus ?? status).focus();
    } catch (error) {
      if (!current() || error.status === 403) { unavailable(); return; }
      status.textContent = 'Could not load reports.';
      actions.append(button('Try again', () => void list(start)));
    } finally { busy = scope.disabled = false; }
  }
  scope.addEventListener('change', () => void list(0));
  doc.addEventListener('visibilitychange', visibility);
  const ready = (async () => {
    try {
      const capability = await handle.opened;
      if (!current() || !capability?.scopes?.length) { unavailable(); return; }
      for (const key of capability.scopes) {
        const option = node('option', titles[key]); option.value = key; scope.append(option);
      }
      label.hidden = false;
      await list(0);
    } catch { unavailable(); }
  })();
  return { ready, close, canClose: () => opened?.canClose() !== false,
    back() { if (opened) return opened.back(); onBack(); return true; } };
}
