import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startEquiFlow } from '../src/index.js';

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
      });
    });
    req.on('error', reject);
  });
}

test('end-to-end L7 proxy distributes traffic, retries failing nodes, and enforces rate limits', async () => {
  const app = await startEquiFlow({
    proxyPort: 0,
    controlPort: 0,
    algorithm: 'round-robin',
    initialBackends: [
      { id: 'n1', host: '127.0.0.1', port: 0, weight: 2, zone: 'z1', latencyMs: 5, errorRate: 0 },
      { id: 'n2', host: '127.0.0.1', port: 0, weight: 2, zone: 'z2', latencyMs: 5, errorRate: 0 },
      { id: 'n3', host: '127.0.0.1', port: 0, weight: 1, zone: 'z3', latencyMs: 5, errorRate: 0 },
    ],
    healthCheck: { intervalMs: 250, timeoutMs: 500, path: '/health', unhealthyThreshold: 1, healthyThreshold: 1 },
    circuitBreaker: { failureThreshold: 2, successThreshold: 1, openDurationMs: 2000 },
    retry: { maxRetries: 2, baseDelayMs: 10, upstreamTimeoutMs: 1000 },
  });

  try {
    const proxyPort = app.lb.server.address().port;
    const baseUrl = `http://127.0.0.1:${proxyPort}`;

    // 1. Round robin should hit every backend once in 3 requests
    const seen = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await get(`${baseUrl}/api/ping`);
      assert.equal(res.statusCode, 200);
      assert.ok(res.headers['x-request-id']);
      seen.push(res.headers['x-backend-node']);
    }
    assert.deepEqual(new Set(seen), new Set(['n1', 'n2', 'n3']));

    // 2. Inject 100% failure into n1; proxy should retry and succeed on healthy nodes
    app.cluster.configure('n1', { errorRate: 1 });
    for (let i = 0; i < 6; i += 1) {
      const res = await get(`${baseUrl}/api/data`);
      assert.equal(res.statusCode, 200);
      assert.notEqual(res.headers['x-backend-node'], 'n1');
    }

    // Circuit breaker on n1 should trip OPEN after consecutive failures
    assert.equal(app.lb.pool.get('n1').circuitBreaker.state, 'OPEN');

    // 3. Switch algorithm to consistent-hash and verify affinity
    app.lb.setAlgorithm('consistent-hash');
    const first = await get(`${baseUrl}/api/cart`, { 'X-Session-Key': 'student-session-99' });
    const second = await get(`${baseUrl}/api/cart`, { 'X-Session-Key': 'student-session-99' });
    assert.equal(first.headers['x-backend-node'], second.headers['x-backend-node']);

    // 4. Enable strict rate limiting and verify HTTP 429
    app.lb.rateLimiter.configure({ enabled: true, capacity: 2, refillPerSecond: 0.1 });
    const r1 = await get(`${baseUrl}/api/limited`, { 'X-Client-Ip': '10.9.9.1' });
    const r2 = await get(`${baseUrl}/api/limited`, { 'X-Client-Ip': '10.9.9.1' });
    const r3 = await get(`${baseUrl}/api/limited`, { 'X-Client-Ip': '10.9.9.1' });
    assert.equal(r1.statusCode, 200);
    assert.equal(r2.statusCode, 200);
    assert.equal(r3.statusCode, 429);
    assert.ok(r3.headers['retry-after']);
  } finally {
    await app.stop();
  }
});
