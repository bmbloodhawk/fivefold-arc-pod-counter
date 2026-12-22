// Zero means no declaration. These are player choices, never inferred from a private deck.
export function validMatching(value) {
  return !!value && typeof value === 'object' && Reflect.ownKeys(value).length === 3
    && ['bracket', 'pace', 'consistency'].every(key => Object.hasOwn(value, key))
    && Number.isInteger(value.bracket) && value.bracket >= 0 && value.bracket <= 5
    && Number.isInteger(value.pace) && value.pace >= 0 && value.pace <= 20
    && ['unknown', 'low', 'medium', 'high'].includes(value.consistency);
}
