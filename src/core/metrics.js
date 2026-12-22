/**
 * Compute Jain's Fairness Index for non-negative distribution counts:
 *   J(x_1, ..., x_n) = (sum(x_i))^2 / (n * sum(x_i^2))
 * Returns 1.0 for perfectly equal distribution, approaching 1/n when skewed to one node.
 */
export function computeJainsFairness(counts) {
  const n = counts.length;
  if (n === 0) return 1;
  let sum = 0;
  let sumSq = 0;
  for (const x of counts) {
    sum += x;
    sumSq += x * x;
  }
  if (sumSq === 0) return 1;
  return Number(((sum * sum) / (n * sumSq)).toFixed(4));
}

export function computePercentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return Number(sortedValues[idx].toFixed(2));
}

/**
 * Rolling telemetry collector with bounded memory (ring-buffer style windows).
 */
export class MetricsCollector {
  constructor(options = {}) {
    this.latencyWindowSize = options.latencyWindowSize ?? 500;
    this.recentRequestsLimit = options.recentRequestsLimit ?? 60;
    this.historyPoints = options.historyPoints ?? 40;
    this.reset();
  }

  reset() {
    this.startedAt = Date.now();
    this.totalRequests = 0;
    this.successCount = 0;
    this.errorCount = 0;
    this.retryCount = 0;
    this.rateLimitedCount = 0;
    this.statusCodes = {};
    this.latencies = [];
    this.requestTimestamps = [];
    this.recentRequests = [];
    this.history = [];
    this.lastHistoryTick = Date.now();
  }

  recordRequest(entry) {
    const now = entry.timestamp || Date.now();
    this.totalRequests += 1;

    if (entry.statusCode === 429) {
      this.rateLimitedCount += 1;
    } else if (entry.statusCode >= 200 && entry.statusCode < 400) {
      this.successCount += 1;
    } else {
      this.errorCount += 1;
    }

    if (entry.attempts && entry.attempts > 1) {
      this.retryCount += entry.attempts - 1;
    }

    const codeBucket = `${Math.floor((entry.statusCode || 500) / 100)}xx`;
    this.statusCodes[codeBucket] = (this.statusCodes[codeBucket] || 0) + 1;

    if (typeof entry.latencyMs === 'number' && Number.isFinite(entry.latencyMs)) {
      this.latencies.push(entry.latencyMs);
      if (this.latencies.length > this.latencyWindowSize) {
        this.latencies.shift();
      }
    }

    this.requestTimestamps.push(now);
    const tenSecAgo = now - 10_000;
    while (this.requestTimestamps.length && this.requestTimestamps[0] < tenSecAgo) {
      this.requestTimestamps.shift();
    }

    this.recentRequests.unshift({
      id: entry.id,
      timestamp: now,
      method: entry.method,
      path: entry.path,
      clientIp: entry.clientIp,
      backendId: entry.backendId || 'none',
      statusCode: entry.statusCode,
      latencyMs: Number((entry.latencyMs || 0).toFixed(1)),
      attempts: entry.attempts || 1,
      algorithm: entry.algorithm,
      error: entry.error || null,
    });
    if (this.recentRequests.length > this.recentRequestsLimit) {
      this.recentRequests.pop();
    }
  }

  getCurrentRps(windowMs = 3000) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let count = 0;
    for (let i = this.requestTimestamps.length - 1; i >= 0; i -= 1) {
      if (this.requestTimestamps[i] >= cutoff) count += 1;
      else break;
    }
    return Number((count / (windowMs / 1000)).toFixed(2));
  }

  sampleHistory(backendSnapshots) {
    const now = Date.now();
    const tenSecAgo = now - 10_000;
    while (this.requestTimestamps.length && this.requestTimestamps[0] < tenSecAgo) {
      this.requestTimestamps.shift();
    }
    const rps = Number((this.requestTimestamps.length / 10).toFixed(1));
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const p50 = computePercentile(sorted, 50);
    const p95 = computePercentile(sorted, 95);
    const p99 = computePercentile(sorted, 99);

    const point = {
      timestamp: now,
      rps,
      p50,
      p95,
      p99,
      totalRequests: this.totalRequests,
      fairness: computeJainsFairness(backendSnapshots.map((b) => b.totalRequests)),
    };
    this.history.push(point);
    if (this.history.length > this.historyPoints) {
      this.history.shift();
    }
    this.lastHistoryTick = now;
    return point;
  }

  snapshot(backendSnapshots = []) {
    const now = Date.now();
    const tenSecAgo = now - 10_000;
    while (this.requestTimestamps.length && this.requestTimestamps[0] < tenSecAgo) {
      this.requestTimestamps.shift();
    }

    const sorted = [...this.latencies].sort((a, b) => a - b);
    const avgLatency =
      this.latencies.length > 0
        ? Number((this.latencies.reduce((acc, v) => acc + v, 0) / this.latencies.length).toFixed(2))
        : 0;

    return {
      uptimeSec: Math.floor((now - this.startedAt) / 1000),
      totalRequests: this.totalRequests,
      successCount: this.successCount,
      errorCount: this.errorCount,
      retryCount: this.retryCount,
      rateLimitedCount: this.rateLimitedCount,
      rps: Number((this.requestTimestamps.length / 10).toFixed(1)),
      errorRate:
        this.totalRequests > 0
          ? Number(((this.errorCount / this.totalRequests) * 100).toFixed(2))
          : 0,
      latency: {
        avg: avgLatency,
        p50: computePercentile(sorted, 50),
        p95: computePercentile(sorted, 95),
        p99: computePercentile(sorted, 99),
      },
      fairness: {
        jainsIndex: computeJainsFairness(backendSnapshots.map((b) => b.totalRequests)),
      },
      statusCodes: { ...this.statusCodes },
      history: this.history.slice(),
      recentRequests: this.recentRequests.slice(0, 25),
    };
  }
}
