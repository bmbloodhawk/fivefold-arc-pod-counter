const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const periods = ['morning', 'afternoon', 'evening'];
export const availabilityLabels = Object.freeze(Object.fromEntries(days.flatMap(day =>
  periods.map(period => [day.slice(0, 3).toLowerCase() + '-' + period, day + ' ' + period]))));
export const availabilityIds = Object.freeze(Object.keys(availabilityLabels));

export const nearbyOptions = {
  deckExpectations: [['precon', 'Precons'], ['upgraded', 'Upgraded'], ['high-power', 'High power']],
  availability: Object.entries(availabilityLabels),
};

// The browse filters and both publication editors use the same ordered choices.
export function appendNearbyPreferences(container, preferences, onChange, fields = ['deckExpectations', 'availability']) {
  const doc = container.ownerDocument;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text) el.textContent = text; return el; };
  for (const [key, title] of [['deckExpectations', 'Deck expectations'], ['availability', 'Usually free']]) {
    if (!fields.includes(key)) continue;
    const group = node('fieldset'), options = nearbyOptions[key], schedule = key === 'availability';
    group.append(node('legend', title));
    const grid = schedule ? node('div') : group;
    if (schedule) {
      grid.className = 'nearby-week';
      grid.append(node('span'), ...['Morning', 'Afternoon', 'Evening'].map(label => node('span', label)));
      group.append(grid);
    }
    for (const [id, label] of options) {
      if (schedule && id.endsWith('-morning')) grid.append(node('span', label.slice(0, 3)));
      const holder = node('label'), input = node('input');
      input.type = 'checkbox'; input.value = id; input.checked = preferences[key].includes(id);
      input.setAttribute('aria-label', label);
      input.addEventListener('change', () => {
        preferences[key] = options.map(([tag]) => tag).filter(tag => tag === id ? input.checked : preferences[key].includes(tag));
        onChange?.(key);
      });
      holder.append(input);
      if (!schedule) holder.append(doc.createTextNode(label));
      grid.append(holder);
    }
    container.append(group);
  }
}
