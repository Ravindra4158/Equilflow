import { CircuitBreaker, BREAKER_STATES } from './circuitBreaker.js';

const EWMA_ALPHA = 0.25;

/**
 * Manages the dynamic pool of upstream backend nodes, per-node health status,
 * active connection counters, EWMA latency, and CircuitBreaker instances.
 */
export class BackendPool {
  constructor(initialBackends = [], circuitBreakerConfig = {}) {
    this.circuitBreakerConfig = circuitBreakerConfig;
    this.backends = new Map();
    for (const def of initialBackends) {
      this.add(def);
    }
  }

  add(def) {
    if (!def.id || !def.port) {
      throw new Error('Backend definition requires id and port');
    }
    const existing = this.backends.get(def.id);
    if (existing) {
      Object.assign(existing, {
        host: def.host || existing.host,
        port: Number(def.port),
        weight: Math.max(1, Number(def.weight) || existing.weight),
        zone: def.zone || existing.zone,
      });
      return existing;
    }

    const node = {
      id: def.id,
      host: def.host || '127.0.0.1',
      port: Number(def.port),
      weight: Math.max(1, Number(def.weight) || 1),
      zone: def.zone || 'local-a',
      healthy: def.healthy !== undefined ? Boolean(def.healthy) : true,
      manuallyDisabled: false,
      activeConnections: 0,
      totalRequests: 0,
      totalErrors: 0,
      ewmaLatencyMs: 0,
      lastLatencyMs: 0,
      consecutiveHealthFails: 0,
      consecutiveHealthPasses: 0,
      lastHealthCheckAt: null,
      lastError: null,
      circuitBreaker: new CircuitBreaker(this.circuitBreakerConfig),
    };
    this.backends.set(node.id, node);
    return node;
  }

  remove(id) {
    return this.backends.delete(id);
  }

  get(id) {
    return this.backends.get(id) || null;
  }

  getAll() {
    return Array.from(this.backends.values());
  }

  /**
   * Returns backends eligible to receive traffic:
   * not manually disabled, currently healthy, and circuit breaker allows execution.
   */
  getEligible(excludeIds = new Set()) {
    const eligible = [];
    for (const node of this.backends.values()) {
      if (excludeIds.has(node.id)) continue;
      if (node.manuallyDisabled || !node.healthy) continue;
      if (!node.circuitBreaker.canExecute()) continue;
      eligible.push(node);
    }
    return eligible;
  }

  recordStart(backend) {
    backend.activeConnections += 1;
    backend.totalRequests += 1;
  }

  recordSuccess(backend, latencyMs) {
    backend.activeConnections = Math.max(0, backend.activeConnections - 1);
    backend.lastLatencyMs = latencyMs;
    backend.ewmaLatencyMs =
      backend.ewmaLatencyMs === 0
        ? latencyMs
        : EWMA_ALPHA * latencyMs + (1 - EWMA_ALPHA) * backend.ewmaLatencyMs;
    backend.lastError = null;
    backend.circuitBreaker.recordSuccess();
  }

  recordFailure(backend, errorMessage) {
    backend.activeConnections = Math.max(0, backend.activeConnections - 1);
    backend.totalErrors += 1;
    backend.lastError = errorMessage || 'upstream error';
    backend.circuitBreaker.recordFailure();
  }

  setManuallyDisabled(id, disabled) {
    const node = this.backends.get(id);
    if (!node) return null;
    node.manuallyDisabled = Boolean(disabled);
    if (!node.manuallyDisabled) {
      node.circuitBreaker.reset();
    }
    return node;
  }

  setWeight(id, weight) {
    const node = this.backends.get(id);
    if (!node) return null;
    node.weight = Math.max(1, Math.min(20, Number(weight) || 1));
    return node;
  }

  resetStats() {
    for (const node of this.backends.values()) {
      node.totalRequests = 0;
      node.totalErrors = 0;
      node.ewmaLatencyMs = 0;
      node.lastLatencyMs = 0;
      node.lastError = null;
      node.circuitBreaker.reset();
    }
  }

  snapshot() {
    return this.getAll().map((node) => ({
      id: node.id,
      host: node.host,
      port: node.port,
      weight: node.weight,
      zone: node.zone,
      healthy: node.healthy,
      manuallyDisabled: node.manuallyDisabled,
      available: !node.manuallyDisabled && node.healthy && node.circuitBreaker.state !== BREAKER_STATES.OPEN,
      activeConnections: node.activeConnections,
      totalRequests: node.totalRequests,
      totalErrors: node.totalErrors,
      ewmaLatencyMs: Number(node.ewmaLatencyMs.toFixed(1)),
      lastLatencyMs: Number(node.lastLatencyMs.toFixed(1)),
      lastHealthCheckAt: node.lastHealthCheckAt,
      lastError: node.lastError,
      circuitBreaker: node.circuitBreaker.snapshot(),
    }));
  }
}
