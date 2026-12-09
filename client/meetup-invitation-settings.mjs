const blockId = /^block_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function mountMeetupInvitationSettings(root, { targetAccountId, isCurrent, request }) {
  const doc = root.ownerDocument;
  const summary = doc.createElement('summary'), status = doc.createElement('p'), list = doc.createElement('ul');
  const retry = doc.createElement('button');
  let generation = 0, busy = false;
  summary.textContent = 'Blocked meetup invitations';
  status.setAttribute('role', 'status');
  retry.type = 'button'; retry.className = 'secondary-action'; retry.textContent = 'Try again'; retry.hidden = true;
  root.append(summary, status, list, retry);

  async function update(remove, control) {
    if (busy || !root.open || !isCurrent()) return;
    busy = true;
    const attempt = generation;
    const current = () => root.open && root.isConnected && generation === attempt && isCurrent();
    control?.setAttribute('aria-disabled', 'true');
    try {
      const value = await request(remove?.id);
      if (!current()) return;
      const blocks = value?.data?.blocks;
      if (value?.targetAccountId !== targetAccountId || !Array.isArray(blocks) || blocks.length > 64
        || blocks.some(block => typeof block?.id !== 'string' || !blockId.test(block.id)
          || typeof block.label !== 'string' || !block.label.trim() || [...block.label].length > 80)) throw new Error();
      const focusedIndex = [...list.querySelectorAll('button')].indexOf(doc.activeElement);
      const retryFocused = doc.activeElement === retry;
      const items = blocks.map(block => {
        const item = doc.createElement('li'), button = doc.createElement('button');
        button.type = 'button'; button.className = 'secondary-action';
        button.textContent = 'Unblock invitations from ' + block.label;
        button.addEventListener('click', () => void update(block, button));
        item.append(button);
        return item;
      });
      list.replaceChildren(...items);
      retry.hidden = true;
      status.textContent = remove ? 'Unblocked meetup invitations from ' + remove.label + '.'
        : blocks.length ? '' : 'No meetup invitations are blocked.';
      if (focusedIndex !== -1 || retryFocused) {
        const following = items[Math.min(Math.max(focusedIndex, 0), items.length - 1)];
        (following?.firstElementChild ?? summary).focus({ preventScroll: true });
      }
    } catch {
      if (current()) {
        status.textContent = remove ? 'Could not confirm the unblock. Check the list and try again.' : 'Could not load blocked meetup invitations.';
        retry.hidden = false;
      }
    } finally {
      if (current()) {
        busy = false;
        control?.removeAttribute('aria-disabled');
      }
    }
  }

  retry.addEventListener('click', () => void update(undefined, retry));
  root.addEventListener('toggle', () => {
    generation++;
    busy = false;
    list.replaceChildren(); status.textContent = ''; retry.hidden = true; retry.removeAttribute('aria-disabled');
    if (root.open) void update();
  });
}
