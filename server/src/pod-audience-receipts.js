import { createCipheriv, createDecipheriv, createSecretKey, randomBytes } from 'node:crypto';

const nonceBytes = 12, tagBytes = 16, maxLength = 6144;
const lifetime = 4 * 60 * 60 * 1000;
const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const unavailable = () => new Error('Pod audience receipt unavailable.');

function binding(viewer, pod, seat) {
  if (!account(viewer) || typeof pod !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(pod)
    || typeof seat !== 'string' || !/^[a-f0-9]{64}$/.test(seat)) throw unavailable();
  return Buffer.from(JSON.stringify(['fivefold-arc-pod-audience-v1', viewer, pod, seat]));
}

function peers(viewer, authors) {
  if (!Array.isArray(authors)) throw unavailable();
  const ids = new Set();
  for (const id of authors) {
    if (!account(id)) throw unavailable();
    if (id !== viewer) ids.add(id);
  }
  return [...ids];
}

// Each worker must receive the same dedicated secret. A receipt identifies
// authors to recheck, never permission to read their content.
export function createPodAudienceReceipts(key) {
  if (key === undefined) return undefined;
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new TypeError('Invalid Pod audience receipt configuration.');
  const secret = createSecretKey(key);

  function seal(viewer, pod, seat, authors) {
    try {
      const aad = binding(viewer, pod, seat);
      const bytes = Buffer.from(JSON.stringify([Date.now(), peers(viewer, authors)]));
      if (nonceBytes + bytes.length + tagBytes > maxLength * 3 / 4) throw unavailable();
      const nonce = randomBytes(nonceBytes);
      const cipher = createCipheriv('aes-256-gcm', secret, nonce, { authTagLength: tagBytes });
      cipher.setAAD(aad);
      return Buffer.concat([nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]).toString('base64url');
    } catch { throw unavailable(); }
  }

  function open(viewer, pod, seat, token) {
    try {
      const aad = binding(viewer, pod, seat);
      if (typeof token !== 'string' || token.length > maxLength || !/^[A-Za-z0-9_-]+$/.test(token)) throw unavailable();
      const bytes = Buffer.from(token, 'base64url');
      if (bytes.length <= nonceBytes + tagBytes || bytes.toString('base64url') !== token) throw unavailable();
      const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, nonceBytes), { authTagLength: tagBytes });
      decipher.setAAD(aad);
      decipher.setAuthTag(bytes.subarray(-tagBytes));
      const plain = Buffer.concat([decipher.update(bytes.subarray(nonceBytes, -tagBytes)), decipher.final()]);
      const data = JSON.parse(plain.toString('utf8'));
      const now = Date.now();
      if (!Array.isArray(data) || data.length !== 2 || !Number.isSafeInteger(data[0])
        || data[0] > now || now - data[0] >= lifetime) throw unavailable();
      return peers(viewer, data[1]);
    } catch { throw unavailable(); }
  }

  return { seal, open };
}
