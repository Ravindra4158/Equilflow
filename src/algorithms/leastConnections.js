/**
 * Least Connections — O(n) time, O(1) space.
 * Routes each request to the healthy backend with the fewest in-flight requests.
 * Ties are broken by weight-normalized active ratio (active / weight), then cursor.
 */
export class LeastConnectionsBalancer {
  constructor() {
    this.name = 'least-connections';
    this.tieBreaker = 0;
  }

  select(backends) {
    if (!backends.length) return null;

    let best = backends[0];
    let bestScore = best.activeConnections / Math.max(1, best.weight || 1);

    const start = this.tieBreaker % backends.length;
    this.tieBreaker = (this.tieBreaker + 1) >>> 0;

    for (let offset = 0; offset < backends.length; offset += 1) {
      const candidate = backends[(start + offset) % backends.length];
      const score = candidate.activeConnections / Math.max(1, candidate.weight || 1);
      if (offset === 0 || score < bestScore) {
        best = candidate;
        bestScore = score;
      }
    }

    return best;
  }

  reset() {
    this.tieBreaker = 0;
  }

  getMetadata() {
    return {
      id: this.name,
      label: 'Least Connections',
      timeComplexity: 'O(n)',
      spaceComplexity: 'O(1)',
      description: 'Selects the node with the lowest weight-normalized active connection count.',
    };
  }
}
