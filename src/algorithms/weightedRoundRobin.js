/**
 * Smooth Weighted Round Robin (SWRR — Nginx algorithm).
 * Time: O(n), Space: O(n) for per-node currentWeight state.
 *
 * Unlike naive weighted round robin (which sends a burst of `weight` requests
 * to a single node before moving on), SWRR interleaves requests smoothly while
 * guaranteeing exact proportional distribution over every cycle of sum(weights).
 */
export class WeightedRoundRobinBalancer {
  constructor() {
    this.name = 'weighted-round-robin';
    this.currentWeights = new Map();
  }

  select(backends) {
    if (!backends.length) return null;
    if (backends.length === 1) return backends[0];

    let totalWeight = 0;
    let best = null;
    let bestWeight = -Infinity;

    for (const backend of backends) {
      const effectiveWeight = Math.max(1, Number(backend.weight) || 1);
      totalWeight += effectiveWeight;

      const prev = this.currentWeights.get(backend.id) || 0;
      const next = prev + effectiveWeight;
      this.currentWeights.set(backend.id, next);

      if (next > bestWeight) {
        bestWeight = next;
        best = backend;
      }
    }

    if (best) {
      this.currentWeights.set(best.id, bestWeight - totalWeight);
    }

    return best;
  }

  reset() {
    this.currentWeights.clear();
  }

  getMetadata() {
    return {
      id: this.name,
      label: 'Weighted Round Robin',
      timeComplexity: 'O(n)',
      spaceComplexity: 'O(n)',
      description: 'Nginx Smooth WRR: interleaves requests proportionally to server weights without bursts.',
    };
  }
}
