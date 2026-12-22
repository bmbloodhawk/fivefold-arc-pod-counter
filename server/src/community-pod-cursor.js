import { createCipheriv, createDecipheriv, createSecretKey, randomBytes } from 'node:crypto';

// The last physical discussion row may be hidden. Neither its ordering key
// nor its length belongs in a Community preview. This is a position only.
// Each read still goes through the current membership and visibility checks.
const invalid = () => new Error('Community page unavailable.');
const lifetime = 4 * 60 * 60 * 1000;
const canonical = value => typeof value === 'string' && /^pd1\.[A-Za-z0-9_-]{1,508}$/.test(value);
function binding(target, podId) {
  if (typeof target !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(target)
    || typeof podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(podId)) throw invalid();
  return Buffer.from(JSON.stringify(['community-pod-page-v1', target, podId, 6]));
}

// A local server can discard continuations at restart. A worker pool needs
// its own dedicated shared key for requests to move between instances.
export function createCommunityPodCursor(key = randomBytes(32)) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new TypeError('Invalid Community page configuration.');
  const secret = createSecretKey(key);
  return {
    seal(target, podId, cursor) {
      if (!canonical(cursor)) throw invalid();
      const plain = Buffer.alloc(520);
      plain.writeBigUInt64BE(BigInt(Date.now()));
      plain.write(cursor, 8, 'ascii');
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', secret, nonce, { authTagLength: 16 });
      cipher.setAAD(binding(target, podId));
      return 'cp1.' + Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]).toString('base64url');
    },
    open(target, podId, token) {
      try {
        if (typeof token !== 'string' || !/^cp1\.[A-Za-z0-9_-]{731}$/.test(token)) throw invalid();
        const bytes = Buffer.from(token.slice(4), 'base64url');
        if (bytes.toString('base64url') !== token.slice(4)) throw invalid();
        const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12), { authTagLength: 16 });
        decipher.setAAD(binding(target, podId));
        decipher.setAuthTag(bytes.subarray(-16));
        const plain = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
        const elapsed = Date.now() - Number(plain.readBigUInt64BE());
        const cursor = plain.toString('ascii', 8).replace(/\0+$/, '');
        if (elapsed < -30000 || elapsed >= lifetime || !canonical(cursor)) throw invalid();
        return cursor;
      } catch { throw invalid(); }
    },
  };
}
