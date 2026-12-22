import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoScaler } from '../src/core/autoScaler.js';
import { BackendPool } from '../src/core/backendPool.js';
import { BackendCluster } from '../src/server/backendCluster.js';

test('autoScaler spawns nodes on high traffic, respects maxNodes, and drains back to 1 node when low', async () => {
  const cluster = new BackendCluster();
  const initial = await cluster.spawn({ id: 'node-1', host: '127.0.0.1', port: 0, latencyMs: 5 });
  const pool = new BackendPool([{ id: initial.id, host: initial.host, port: initial.port, weight: 2 }]);

  let simulatedRps = 20;
  let clock = 1000;

  const scaler = new AutoScaler({
    pool,
    cluster,
    healthChecker: null,
    metrics: { getCurrentRps: () => simulatedRps },
    options: {
      enabled: true,
      minNodes: 1,
      maxNodes: 3,
      scaleUpRpsPerNode: 6,
      scaleDownRpsPerNode: 1.5,
      scaleUpConsecutive: 2,
      scaleDownConsecutive: 2,
      scaleUpCooldownMs: 1000,
      scaleDownCooldownMs: 1000,
      drainTimeoutMs: 500,
      now: () => clock,
    },
  });

  try {
    // Tick 1: high load (20 / 1 = 20 >= 6), hysteresis waits for 2nd tick
    await scaler.evaluate();
    assert.equal(pool.getAll().length, 1);

    // Tick 2: still high -> scales 1 -> 2
    clock += 1000;
    await scaler.evaluate();
    assert.equal(pool.getAll().length, 2);

    // Ticks 3 & 4: still high (20 / 2 = 10 >= 6) -> scales 2 -> 3 (maxNodes)
    clock += 1000;
    await scaler.evaluate();
    clock += 1000;
    await scaler.evaluate();
    assert.equal(pool.getAll().length, 3);

    // Verify cap: stays at maxNodes even under extreme load
    simulatedRps = 100;
    clock += 2000;
    await scaler.evaluate();
    clock += 2000;
    await scaler.evaluate();
    assert.equal(pool.getAll().length, 3);

    // Traffic drops low (0.5 req/s) -> scales down 3 -> 2 -> 1 (single node)
    simulatedRps = 0.5;
    clock += 2000;
    await scaler.evaluate();
    clock += 2000;
    await scaler.evaluate();
    assert.equal(pool.getAll().length, 2);

    clock += 2000;
    await scaler.evaluate();
    clock += 2000;
    await scaler.evaluate();
    assert.equal(pool.getAll().length, 1);

    // Floor guarantee: never scales below minNodes (1)
    simulatedRps = 0;
    clock += 5000;
    await scaler.evaluate();
    clock += 5000;
    await scaler.evaluate();
    assert.equal(pool.getAll().length, 1);

    const snap = scaler.snapshot();
    assert.ok(snap.events.some((e) => e.type === 'SCALE_UP'));
    assert.ok(snap.events.some((e) => e.type === 'SCALE_DOWN'));
  } finally {
    await cluster.stopAll();
  }
});
