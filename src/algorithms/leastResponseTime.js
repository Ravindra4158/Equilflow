/**
 * Least Response Time (EWMA) — O(n) time, O(1) space.
 * Combines each backend's Exponentially Weighted Moving Average latency with
 * its active connection count: score = ewmaLatencyMs * (1 + activeConnections).
 *
 * Unsampled nodes are probed first using a small default prior so newly added
 * servers immediately receive traffic and warm up their EWMA estimate.
 */
export class LeastResponseTimeBalancer {
  constructor() {
    this.name = 'least-response-time';
    this.tieBreaker = 0;
  }

  select(backends) {
    if (!backends.length) return null;

    const start = this.tieBreaker % backends.length;
    this.tieBreaker = (this.tieBreaker + 1) >>> 0;

    let best = null;
    let bestScore = Infinity;

    for (let offset = 0; offset < backends.length; offset += 1) {
      const candidate = backends[(start + offset) % backends.length];
      const latency = candidate.ewmaLatencyMs > 0 ? candidate.ewmaLatencyMs : 10;
      const weight = Math.max(1, candidate.weight || 1);
      const score = (latency * (1 + candidate.activeConnections)) / Math.sqrt(weight);

      if (score < bestScore) {
        bestScore = score;
        best = candidate;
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
      label: 'Least Response Time',
      timeComplexity: 'O(n)',
      spaceComplexity: 'O(1)',
      description: 'Scores nodes by EWMA latency multiplied by active connections to avoid slow backends.',
    };
  }
}
