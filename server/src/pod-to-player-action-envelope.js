import { createCipheriv, createDecipheriv, createSecretKey, randomBytes } from 'node:crypto';
import { competitionError } from './competition-values.js';
import { capturePodToPlayerPreparedAction } from './pod-to-player-challenge-service.js';

const unavailable = () => competitionError('That Pod or group content is unavailable.', 404, 'GROUP_CONTENT_UNAVAILABLE');
const storage = () => competitionError('Group content is unavailable. Try again later.', 503, 'GROUP_CONTENT_STORAGE');
const operations = new Set(['request', 'approval', 'disable', 'send']);
const target = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(value);
const aad = keyId => Buffer.from(JSON.stringify(['fivefold-arc-pod-to-player-action-v1', keyId]), 'utf8');
function bytes(value, length, maximum = length) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw unavailable();
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length < length || decoded.length > maximum || decoded.toString('base64url') !== value) throw unavailable();
  return decoded;
}
function capture(action, operation, actorTarget) {
  if (!operations.has(operation) || !target(actorTarget)) throw unavailable();
  const copied = capturePodToPlayerPreparedAction(action, operation);
  if (copied.actorTarget !== actorTarget) throw unavailable();
  return copied;
}

// Feature-specific confidentiality/integrity only. Opened actions still require
// the core's verified actor and complete current source/point authorization.
// No store, provider, clock, key lookup, token consumption or async work lives
// here. All same-audience instances/recovery must receive the same explicit key.
export class PodToPlayerActionEnvelope {
  #key;
  #keyId;
  constructor({ enabled = false, key, keyId } = {}) {
    if (enabled !== true || !Buffer.isBuffer(key) || key.length !== 32 || !id(keyId)) return;
    this.#key = createSecretKey(Buffer.from(key));
    this.#keyId = keyId;
  }
  get enabled() { return this.#key !== undefined; }
  #ready() { if (!this.enabled) throw unavailable(); }
  seal(input, operation, actorTarget) {
    this.#ready();
    let action;
    try { action = capture(input, operation, actorTarget); }
    catch { throw unavailable(); }
    try {
      const plaintext = Buffer.from(JSON.stringify(action), 'utf8');
      if (!plaintext.length || plaintext.length > 4096) throw storage();
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', this.#key, iv, { authTagLength: 16 });
      cipher.setAAD(aad(this.#keyId));
      const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      return ['p2a1', this.#keyId, iv.toString('base64url'), encrypted.toString('base64url'), tag.toString('base64url')].join('.');
    } catch { throw storage(); }
  }
  open(token, operation, actorTarget) {
    this.#ready();
    try {
      if (!operations.has(operation) || !target(actorTarget) || typeof token !== 'string' || token.length > 8192) throw unavailable();
      const parts = token.split('.');
      if (parts.length !== 5 || parts[0] !== 'p2a1' || parts[1] !== this.#keyId) throw unavailable();
      const iv = bytes(parts[2], 12), encrypted = bytes(parts[3], 1, 4096), tag = bytes(parts[4], 16);
      const decipher = createDecipheriv('aes-256-gcm', this.#key, iv, { authTagLength: 16 });
      decipher.setAAD(aad(this.#keyId));
      decipher.setAuthTag(tag);
      // Do not decode, parse or use update output until final authenticates.
      const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      const action = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
      return capture(action, operation, actorTarget);
    } catch { throw unavailable(); }
  }
}
