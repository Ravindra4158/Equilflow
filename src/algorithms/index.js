import { RoundRobinBalancer } from './roundRobin.js';
import { WeightedRoundRobinBalancer } from './weightedRoundRobin.js';
import { LeastConnectionsBalancer } from './leastConnections.js';
import { LeastResponseTimeBalancer } from './leastResponseTime.js';
import { IpHashBalancer } from './ipHash.js';
import { ConsistentHashBalancer } from './consistentHash.js';

const FACTORIES = {
  'round-robin': () => new RoundRobinBalancer(),
  'weighted-round-robin': () => new WeightedRoundRobinBalancer(),
  'least-connections': () => new LeastConnectionsBalancer(),
  'least-response-time': () => new LeastResponseTimeBalancer(),
  'ip-hash': () => new IpHashBalancer(),
  'consistent-hash': (opts) => new ConsistentHashBalancer(opts?.consistentHash?.virtualNodes),
};

export function createAlgorithm(name, options = {}) {
  const factory = FACTORIES[name];
  if (!factory) {
    throw new Error(`Unknown algorithm "${name}". Valid options: ${Object.keys(FACTORIES).join(', ')}`);
  }
  return factory(options);
}

export function listAlgorithms() {
  return Object.keys(FACTORIES).map((name) => FACTORIES[name]().getMetadata());
}

export const ALGORITHM_NAMES = Object.freeze(Object.keys(FACTORIES));
