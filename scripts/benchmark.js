import http from 'node:http';
import { startEquiFlow } from '../src/index.js';
import { ALGORITHM_NAMES } from '../src/algorithms/index.js';
import { computeJainsFairness, computePercentile } from '../src/core/metrics.js';

const REQUESTS_PER_ALGO = Number(process.env.BENCH_REQUESTS) || 120;
const CONCURRENCY = Number(process.env.BENCH_CONCURRENCY) || 12;

function runLoad(port, totalRequests, concurrency) {
  return new Promise((resolve) => {
    let launched = 0;
    let completed = 0;
    const latencies = [];
    const counts = {};
    const started = Date.now();

    const step = () => {
      while (launched < totalRequests && launched - completed < concurrency) {
        const idx = launched;
        launched += 1;
        const reqStart = Date.now();
        const clientIp = `10.10.0.${(idx % 16) + 1}`;
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: `/api/item/${idx % 20}`,
            method: 'GET',
            headers: {
              'X-Client-Ip': clientIp,
              'X-Session-Key': `sess-${idx % 16}`,
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => {
              const node = res.headers['x-backend-node'] || 'none';
              counts[node] = (counts[node] || 0) + 1;
              latencies.push(Date.now() - reqStart);
              completed += 1;
              if (completed >= totalRequests) {
                resolve({ durationMs: Date.now() - started, latencies, counts });
              } else {
                step();
              }
            });
          },
        );
        req.on('error', () => {
          completed += 1;
          if (completed >= totalRequests) {
            resolve({ durationMs: Date.now() - started, latencies, counts });
          } else {
            step();
          }
        });
        req.end();
      }
    };

    step();
  });
}

const app = await startEquiFlow({
  proxyPort: 0,
  controlPort: 0,
  initialBackends: [
    { id: 'fast-w3', host: '127.0.0.1', port: 0, weight: 3, zone: 'z1', latencyMs: 10, errorRate: 0 },
    { id: 'mid-w2', host: '127.0.0.1', port: 0, weight: 2, zone: 'z2', latencyMs: 25, errorRate: 0 },
    { id: 'slow-w1', host: '127.0.0.1', port: 0, weight: 1, zone: 'z3', latencyMs: 60, errorRate: 0 },
    { id: 'mid-w2b', host: '127.0.0.1', port: 0, weight: 2, zone: 'z1', latencyMs: 28, errorRate: 0 },
  ],
  healthCheck: { intervalMs: 5000, timeoutMs: 1000, path: '/health', unhealthyThreshold: 2, healthyThreshold: 1 },
});

const proxyPort = app.lb.server.address().port;

console.log(`\nEquiFlow Algorithm Benchmark (${REQUESTS_PER_ALGO} req, concurrency ${CONCURRENCY})`);
console.log('Heterogeneous cluster: fast-w3(10ms, w=3), mid-w2(25ms, w=2), slow-w1(60ms, w=1), mid-w2b(28ms, w=2)\n');

const header = [
  'Algorithm'.padEnd(22),
  'RPS'.padStart(7),
  'p50'.padStart(7),
  'p95'.padStart(7),
  'p99'.padStart(7),
  'Jain'.padStart(7),
  '  Distribution',
].join(' | ');
console.log(header);
console.log('-'.repeat(header.length + 24));

try {
  for (const algo of ALGORITHM_NAMES) {
    app.lb.resetMetrics();
    app.lb.setAlgorithm(algo);
    const result = await runLoad(proxyPort, REQUESTS_PER_ALGO, CONCURRENCY);
    const sorted = result.latencies.sort((a, b) => a - b);
    const rps = ((REQUESTS_PER_ALGO / result.durationMs) * 1000).toFixed(1);
    const p50 = `${computePercentile(sorted, 50).toFixed(0)}ms`;
    const p95 = `${computePercentile(sorted, 95).toFixed(0)}ms`;
    const p99 = `${computePercentile(sorted, 99).toFixed(0)}ms`;
    const jain = computeJainsFairness(app.lb.pool.getAll().map((b) => result.counts[b.id] || 0)).toFixed(3);
    const dist = Object.entries(result.counts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v}`)
      .join(' ');

    console.log(
      [
        algo.padEnd(22),
        rps.padStart(7),
        p50.padStart(7),
        p95.padStart(7),
        p99.padStart(7),
        jain.padStart(7),
        `  ${dist}`,
      ].join(' | '),
    );
  }
} finally {
  await app.stop();
}
console.log('');
