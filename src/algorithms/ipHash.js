/**
 * IP Hash (FNV-1a 32-bit) — O(k) key hash, O(1) space.
 * Provides deterministic session affinity (sticky routing) based on client IP.
 * Trade-off: adding or removing a backend remaps ~(N-1)/N keys (unlike Consistent Hashing).
 */
export function fnv1a32(input) {
  let hash = 0x811c9dc5;
  const str = String(input || '127.0.0.1');
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export class IpHashBalancer {
  constructor() {
    this.name = 'ip-hash';
  }

  select(backends, context = {}) {
    if (!backends.length) return null;
    const key = context.clientIp || context.sessionKey || '127.0.0.1';
    const index = fnv1a32(key) % backends.length;
    return backends[index];
  }

  reset() {
    // Stateless
  }

  getMetadata() {
    return {
      id: this.name,
      label: 'IP Hash',
      timeComplexity: 'O(1)',
      spaceComplexity: 'O(1)',
      description: 'Deterministic FNV-1a modulo hash of client IP for simple sticky session affinity.',
    };
  }
}
