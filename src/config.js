/**
 * Central configuration defaults for the EquiFlow Layer-7 Load Balancer.
 * Values can be overridden via environment variables or programmatic options.
 */

export const DEFAULT_CONFIG = Object.freeze({
  proxyPort: Number(process.env.PROXY_PORT) || 8080,
  controlPort: Number(process.env.CONTROL_PORT) || 3000,
  algorithm: process.env.LB_ALGORITHM || 'round-robin',
  backendBasePort: Number(process.env.BACKEND_BASE_PORT) || 4001,
  initialBackends: [
    { id: 'node-alpha', host: '127.0.0.1', port: 4001, weight: 3, zone: 'ap-south-1a', latencyMs: 22, errorRate: 0 },
    { id: 'node-beta', host: '127.0.0.1', port: 4002, weight: 2, zone: 'ap-south-1b', latencyMs: 38, errorRate: 0 },
    { id: 'node-gamma', host: '127.0.0.1', port: 4003, weight: 1, zone: 'ap-south-1c', latencyMs: 55, errorRate: 0 },
    { id: 'node-delta', host: '127.0.0.1', port: 4004, weight: 2, zone: 'ap-south-1a', latencyMs: 30, errorRate: 0 },
  ],
  healthCheck: {
    intervalMs: 4000,
    timeoutMs: 1500,
    path: '/health',
    unhealthyThreshold: 2,
    healthyThreshold: 1,
  },
  circuitBreaker: {
    failureThreshold: 3,
    successThreshold: 2,
    openDurationMs: 8000,
  },
  retry: {
    maxRetries: 2,
    baseDelayMs: 60,
    upstreamTimeoutMs: 4000,
  },
  rateLimiter: {
    enabled: false,
    capacity: 25,
    refillPerSecond: 10,
  },
  autoScaler: {
    enabled: false,
    minNodes: 1,
    maxNodes: 8,
    scaleUpRpsPerNode: 5,
    scaleDownRpsPerNode: 1.5,
    evaluationIntervalMs: 1000,
    scaleUpCooldownMs: 2500,
    scaleDownCooldownMs: 3500,
    scaleUpConsecutive: 2,
    scaleDownConsecutive: 3,
    drainTimeoutMs: 1500,
    defaultWeight: 2,
    defaultLatencyMs: 28,
  },
  metrics: {
    latencyWindowSize: 500,
    recentRequestsLimit: 60,
    historyPoints: 40,
    sseIntervalMs: 750,
  },
  consistentHash: {
    virtualNodes: 120,
  },
});

export function mergeConfig(overrides = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...overrides,
    healthCheck: { ...DEFAULT_CONFIG.healthCheck, ...(overrides.healthCheck || {}) },
    circuitBreaker: { ...DEFAULT_CONFIG.circuitBreaker, ...(overrides.circuitBreaker || {}) },
    retry: { ...DEFAULT_CONFIG.retry, ...(overrides.retry || {}) },
    rateLimiter: { ...DEFAULT_CONFIG.rateLimiter, ...(overrides.rateLimiter || {}) },
    autoScaler: { ...DEFAULT_CONFIG.autoScaler, ...(overrides.autoScaler || {}) },
    metrics: { ...DEFAULT_CONFIG.metrics, ...(overrides.metrics || {}) },
    consistentHash: { ...DEFAULT_CONFIG.consistentHash, ...(overrides.consistentHash || {}) },
    initialBackends: overrides.initialBackends || DEFAULT_CONFIG.initialBackends.map((b) => ({ ...b })),
  };
}
