/**
 * Round Robin (RR) — O(1) time, O(1) space.
 * Cycles sequentially through the list of eligible backends.
 */
export class RoundRobinBalancer {
  constructor() {
    this.name = 'round-robin';
    this.cursor = 0;
  }

  select(backends) {
    if (!backends.length) return null;
    const index = this.cursor % backends.length;
    this.cursor = (this.cursor + 1) >>> 0;
    return backends[index];
  }

  reset() {
    this.cursor = 0;
  }

  getMetadata() {
    return {
      id: this.name,
      label: 'Round Robin',
      timeComplexity: 'O(1)',
      spaceComplexity: 'O(1)',
      description: 'Cycles evenly across healthy backends regardless of weight or current load.',
    };
  }
}
