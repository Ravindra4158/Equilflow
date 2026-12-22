import { fnv1a32 } from './ipHash.js';

/**
 * Consistent Hash Ring with Virtual Nodes (vnodes).
 * Build time: O(M log M) where M = N * virtualNodes (cached until pool changes).
 * Lookup time: O(log M) via binary search.
 * Space: O(M).
 *
 * When a node is added or removed, only ~1/N keys remap on average,
 * preserving cache locality and session affinity across topology changes.
 */
/**
 * Murmur3 fmix32 finalizer applied on top of FNV-1a to achieve full bit avalanche.
 * Without finalization, sequential suffixes like "#vnode-0", "#vnode-1" cluster on the ring.
 */
function ringHash(input) {
  let h = fnv1a32(input);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export class ConsistentHashBalancer {
  constructor(virtualNodes = 120) {
    this.name = 'consistent-hash';
    this.virtualNodes = Math.max(10, Number(virtualNodes) || 120);
    this.ring = []; // sorted array of { hash, backendId }
    this.lastSignature = '';
  }

  _buildRing(backends) {
    const entries = [];
    for (const backend of backends) {
      const replicas = Math.max(1, Math.round(this.virtualNodes * (backend.weight || 1) / 2));
      for (let v = 0; v < replicas; v += 1) {
        entries.push({
          hash: ringHash(`${backend.id}#vnode-${v}`),
          backendId: backend.id,
        });
      }
    }
    entries.sort((a, b) => a.hash - b.hash);
    this.ring = entries;
  }

  _ensureRing(backends) {
    const signature = backends.map((b) => `${b.id}:${b.weight || 1}`).join('|');
    if (signature !== this.lastSignature) {
      this._buildRing(backends);
      this.lastSignature = signature;
    }
  }

  _findClockwise(targetHash) {
    let low = 0;
    let high = this.ring.length - 1;
    let answer = 0;

    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (this.ring[mid].hash >= targetHash) {
        answer = mid;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }

    return this.ring[answer];
  }

  select(backends, context = {}) {
    if (!backends.length) return null;
    this._ensureRing(backends);

    const key = context.sessionKey || context.clientIp || context.path || 'default-key';
    const keyHash = ringHash(key);
    const slot = this._findClockwise(keyHash);
    return backends.find((b) => b.id === slot.backendId) || backends[0];
  }

  getRingSnapshot() {
    return this.ring.slice();
  }

  reset() {
    this.ring = [];
    this.lastSignature = '';
  }

  getMetadata() {
    return {
      id: this.name,
      label: 'Consistent Hash Ring',
      timeComplexity: 'O(log V)',
      spaceComplexity: 'O(V)',
      description: 'Virtual-node hash ring minimizing key remapping (~1/N) when servers join or fail.',
    };
  }
}
