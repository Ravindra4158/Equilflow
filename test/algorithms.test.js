import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlgorithm, ALGORITHM_NAMES } from '../src/algorithms/index.js';

function makeBackends() {
  return [
    { id: 'a', weight: 3, activeConnections: 0, ewmaLatencyMs: 20 },
    { id: 'b', weight: 2, activeConnections: 0, ewmaLatencyMs: 50 },
    { id: 'c', weight: 1, activeConnections: 0, ewmaLatencyMs: 90 },
  ];
}

test('registry exposes all 6 algorithms', () => {
  assert.equal(ALGORITHM_NAMES.length, 6);
  for (const name of ALGORITHM_NAMES) {
    const algo = createAlgorithm(name);
    assert.equal(algo.name, name);
    assert.ok(algo.getMetadata().timeComplexity);
  }
});

test('round-robin cycles evenly across backends', () => {
  const rr = createAlgorithm('round-robin');
  const pool = makeBackends();
  const picks = Array.from({ length: 9 }, () => rr.select(pool).id);
  assert.deepEqual(picks, ['a', 'b', 'c', 'a', 'b', 'c', 'a', 'b', 'c']);
});

test('smooth weighted round-robin matches weights without bursting', () => {
  const wrr = createAlgorithm('weighted-round-robin');
  const pool = makeBackends(); // weights 3, 2, 1 => total 6
  const counts = { a: 0, b: 0, c: 0 };
  const sequence = [];

  for (let i = 0; i < 6; i += 1) {
    const pick = wrr.select(pool).id;
    sequence.push(pick);
    counts[pick] += 1;
  }

  assert.deepEqual(counts, { a: 3, b: 2, c: 1 });
  // Ensure 'a' is interleaved rather than picked 3 times consecutively
  assert.notDeepEqual(sequence.slice(0, 3), ['a', 'a', 'a']);
});

test('least-connections selects lowest weight-normalized active load', () => {
  const lc = createAlgorithm('least-connections');
  const pool = [
    { id: 'a', weight: 1, activeConnections: 5 },
    { id: 'b', weight: 1, activeConnections: 1 },
    { id: 'c', weight: 4, activeConnections: 2 }, // ratio 0.5 < 1
  ];
  assert.equal(lc.select(pool).id, 'c');
});

test('least-response-time prefers faster backend under equal connections', () => {
  const lrt = createAlgorithm('least-response-time');
  const pool = [
    { id: 'slow', weight: 1, activeConnections: 0, ewmaLatencyMs: 250 },
    { id: 'fast', weight: 1, activeConnections: 0, ewmaLatencyMs: 12 },
    { id: 'mid', weight: 1, activeConnections: 0, ewmaLatencyMs: 60 },
  ];
  assert.equal(lrt.select(pool).id, 'fast');
});

test('ip-hash provides deterministic sticky routing per client IP', () => {
  const ipHash = createAlgorithm('ip-hash');
  const pool = makeBackends();
  const first = ipHash.select(pool, { clientIp: '192.168.10.42' }).id;
  for (let i = 0; i < 10; i += 1) {
    assert.equal(ipHash.select(pool, { clientIp: '192.168.10.42' }).id, first);
  }
});

test('consistent-hash stays stable and remaps far fewer keys than modulo hashing on node addition', () => {
  const ch = createAlgorithm('consistent-hash', { consistentHash: { virtualNodes: 150 } });
  const ipHash = createAlgorithm('ip-hash');

  const pool3 = [
    { id: 'node-1', weight: 2 },
    { id: 'node-2', weight: 2 },
    { id: 'node-3', weight: 2 },
  ];
  const pool4 = [...pool3, { id: 'node-4', weight: 2 }];

  const keys = Array.from({ length: 400 }, (_, i) => `user-${i}`);
  let chRemapped = 0;
  let modRemapped = 0;

  for (const key of keys) {
    const chBefore = ch.select(pool3, { sessionKey: key }).id;
    const chAfter = ch.select(pool4, { sessionKey: key }).id;
    if (chBefore !== chAfter) chRemapped += 1;

    const modBefore = ipHash.select(pool3, { sessionKey: key, clientIp: key }).id;
    const modAfter = ipHash.select(pool4, { sessionKey: key, clientIp: key }).id;
    if (modBefore !== modAfter) modRemapped += 1;
  }

  // Theoretical: consistent hash remaps ~25% (1/4), modulo remaps ~75% (3/4)
  assert.ok(chRemapped < modRemapped, `expected consistent hash (${chRemapped}) < modulo (${modRemapped})`);
  assert.ok(chRemapped / keys.length < 0.45, `consistent hash remap ratio too high: ${chRemapped / keys.length}`);
});
