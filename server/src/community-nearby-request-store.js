import { isDeepStrictEqual } from 'node:util';
import { decodeNearbyRequest, nearbyRequestPath, nearbyRequestFailure, requestConflict, nearbyRequestOperation,
  changeNearbyRequestPoint, eraseNearbyRequestPoint } from './community-nearby-request-values.js';

export class NearbyRequests {
  constructor({ store }) { this.store = store; }
  async read(id) {
    try {
      const point = decodeNearbyRequest(await this.store.read(nearbyRequestPath(id)));
      if (point && point.state !== 'closed' && point.id !== id) throw nearbyRequestFailure();
      return point;
    }
    catch { throw nearbyRequestFailure(); }
  }
  async prepareSend(next) {
    next = decodeNearbyRequest(next);
    if (next?.state !== 'active' || next.revision !== 1 || next.status !== 'pending') throw nearbyRequestFailure();
    const current = await this.read(next.id);
    if (current?.state === 'closed' || current && current.sendDigest !== next.sendDigest) throw requestConflict();
    return { baseRevision: current?.revision ?? 0, next: current ?? next, sendDigest: next.sendDigest };
  }
  prepareChange(point, role, input, now) {
    const operation = nearbyRequestOperation(point, role, input);
    return { baseRevision: point.revision, next: changeNearbyRequestPoint(point, role, input, now), role, operation: operation.input };
  }
  async commit(id, attempt, beforeWrite) {
    if (attempt?.next?.id !== id) throw nearbyRequestFailure();
    let expected;
    try {
      const saved = await this.store.update(nearbyRequestPath(id), raw => {
        const current = decodeNearbyRequest(raw);
        if (current && current.state !== 'closed' && current.id !== id) throw nearbyRequestFailure();
        if (current?.state === 'closed') throw requestConflict();
        if (current && (isDeepStrictEqual(current, attempt.next) || attempt.sendDigest && current.sendDigest === attempt.sendDigest
          || attempt.operation && nearbyRequestOperation(current, attempt.role, attempt.operation).prior)) { expected = current; return raw; }
        if ((current?.revision ?? 0) !== attempt.baseRevision) throw requestConflict();
        expected = attempt.next; return structuredClone(expected);
      }, { beforeWrite });
      if (!expected || !isDeepStrictEqual(decodeNearbyRequest(saved), expected)) throw nearbyRequestFailure();
      return expected;
    } catch (cause) {
      if (['NEARBY_REQUEST_CONFLICT', 'NEARBY_REQUEST_STORAGE', 'NEARBY_REQUEST_UNAVAILABLE'].includes(cause?.code)) throw cause;
      throw nearbyRequestFailure('NEARBY_REQUEST_SAVE_UNKNOWN');
    }
  }
  async erase(ref) {
    let expected;
    const saved = await this.store.update(nearbyRequestPath(ref.id), raw => {
      const current = decodeNearbyRequest(raw); expected = eraseNearbyRequestPoint(current, ref);
      return isDeepStrictEqual(current, expected) ? raw : structuredClone(expected);
    });
    if (!expected || !isDeepStrictEqual(decodeNearbyRequest(saved), expected)) throw nearbyRequestFailure();
    return { erased: true };
  }
}
