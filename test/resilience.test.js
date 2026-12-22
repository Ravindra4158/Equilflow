import test from 'node:test';
import assert from 'node:assert/strict';
import { CircuitBreaker, BREAKER_STATES } from '../src/core/circuitBreaker.js';
import { TokenBucketRateLimiter } from '../src/core/rateLimiter.js';
import { computeJainsFairness, computePercentile } from '../src/core/metrics.js';

test('circuit breaker transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED', () => {
  let clock = 1000;
  const cb = new CircuitBreaker({
    failureThreshold: 3,
    successThreshold: 2,
    openDurationMs: 5000,
    now: () => clock,
  });

  assert.equal(cb.state, BREAKER_STATES.CLOSED);
  assert.equal(cb.canExecute(), true);

  cb.recordFailure();
  cb.recordFailure();
  assert.equal(cb.state, BREAKER_STATES.CLOSED);
  cb.recordFailure();
  assert.equal(cb.state, BREAKER_STATES.OPEN);
  assert.equal(cb.canExecute(), false);

  // Advance past open cooldown
  clock += 5000;
  assert.equal(cb.canExecute(), true);
  assert.equal(cb.state, BREAKER_STATES.HALF_OPEN);
  // While first probe is in flight, concurrent probes are blocked
  assert.equal(cb.canExecute(), false);

  cb.recordSuccess();
  assert.equal(cb.state, BREAKER_STATES.HALF_OPEN);
  assert.equal(cb.canExecute(), true);
  cb.recordSuccess();
  assert.equal(cb.state, BREAKER_STATES.CLOSED);
});

test('circuit breaker re-opens immediately on failure in HALF_OPEN', () => {
  let clock = 0;
  const cb = new CircuitBreaker({
    failureThreshold: 1,
    successThreshold: 2,
    openDurationMs: 1000,
    now: () => clock,
  });

  cb.recordFailure();
  assert.equal(cb.state, BREAKER_STATES.OPEN);
  clock += 1000;
  assert.equal(cb.canExecute(), true);
  assert.equal(cb.state, BREAKER_STATES.HALF_OPEN);

  cb.recordFailure();
  assert.equal(cb.state, BREAKER_STATES.OPEN);
});

test('token bucket enforces burst capacity and refills over time', () => {
  let clock = 0;
  const limiter = new TokenBucketRateLimiter({
    enabled: true,
    capacity: 3,
    refillPerSecond: 2,
    now: () => clock,
  });

  assert.equal(limiter.consume('client-1').allowed, true);
  assert.equal(limiter.consume('client-1').allowed, true);
  assert.equal(limiter.consume('client-1').allowed, true);
  const blocked = limiter.consume('client-1');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);

  // Separate client has its own independent bucket
  assert.equal(limiter.consume('client-2').allowed, true);

  // Advance 500ms => 1 token refilled
  clock += 500;
  assert.equal(limiter.consume('client-1').allowed, true);
  assert.equal(limiter.consume('client-1').allowed, false);
});

test('metrics helpers compute Jain fairness index and percentiles accurately', () => {
  assert.equal(computeJainsFairness([25, 25, 25, 25]), 1);
  assert.equal(computeJainsFairness([100, 0, 0, 0]), 0.25);

  const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  assert.equal(computePercentile(values, 50), 50);
  assert.equal(computePercentile(values, 95), 100);
  assert.equal(computePercentile([], 50), 0);
});
