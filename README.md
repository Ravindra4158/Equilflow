# EquiFlow — Layer-7 HTTP Load Balancer in JavaScript

A zero-dependency, production-inspired **Layer-7 HTTP Load Balancer** built in pure Node.js (ESM) for demonstrating core distributed systems concepts: routing algorithms, consistent hashing, active health checking, circuit breakers, token-bucket rate limiting, retries with exponential backoff, and live telemetry.

## Features

- **6 Routing Algorithms** (hot-swappable at runtime):
  1. `round-robin` — `O(1)` sequential cycling
  2. `weighted-round-robin` — Nginx Smooth Weighted Round Robin (burst-free interleaving)
  3. `least-connections` — weight-normalized in-flight connection balancing
  4. `least-response-time` — EWMA latency × active connections scoring
  5. `ip-hash` — FNV-1a 32-bit deterministic sticky session routing
  6. `consistent-hash` — virtual-node hash ring with `O(log V)` binary search (~`1/N` key remapping)
- **Fault Tolerance & Traffic Control**:
  - Active HTTP `/health` probing with hysteresis thresholds (anti-flapping)
  - Per-backend **Circuit Breaker** (`CLOSED → OPEN → HALF_OPEN`)
  - **Horizontal Auto-Scaler** (`src/core/autoScaler.js`) — spawns new worker servers as `req/s per node` crosses the scale-up threshold and gracefully drains back down to `1` single node when traffic subsides (with hysteresis & cooldowns)
  - Automatic retries on transient `502/503/504`/network errors with exponential backoff
  - Per-client **Token Bucket** rate limiter returning `429 Too Many Requests` with `Retry-After`
  - Standard reverse-proxy headers: `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Request-Id`, `X-Backend-Node`, `X-LB-Algorithm`, `X-LB-Attempt`
- **Live Observability**:
  - Rolling `p50` / `p95` / `p99` latency percentiles and RPS
  - **Jain's Fairness Index** (`(∑xᵢ)² / (n·∑xᵢ²)`) quantifying load distribution balance
  - Real-time Server-Sent Events (SSE) control dashboard with animated routing topology, latency chart, fault injection, and dynamic worker scaling
- **Zero External Dependencies**: Built purely with Node.js core modules (`node:http`, `node:crypto`, `node:events`, `node:test`).

## Quick Start

Requires **Node.js ≥ 20** (tested on Node 22).

```bash
# Start backend worker cluster + L7 proxy (:8080) + control dashboard (:3000)
npm start

# Run unit + end-to-end integration tests
npm test

# Benchmark all 6 algorithms against a heterogeneous worker cluster
npm run bench
```

Open `http://localhost:3000` for the interactive control plane, or send requests directly to the reverse proxy:

```bash
curl -i http://localhost:8080/api/order
curl -i -H "X-Session-Key: user-42" http://localhost:8080/api/cart
```

## Project Structure

```text
load-balancer-js/
├── src/
│   ├── algorithms/       # 6 interchangeable routing strategies + registry
│   ├── core/             # LoadBalancer proxy, BackendPool, CircuitBreaker, HealthChecker, RateLimiter, Metrics
│   ├── server/           # Real multi-port BackendCluster + REST/SSE ControlPlane
│   ├── config.js         # Env-overridable defaults
│   └── index.js          # Entrypoint with graceful SIGINT/SIGTERM shutdown
├── public/               # Vanilla HTML5/CSS/JS live control dashboard
├── scripts/benchmark.js  # Multi-algorithm concurrent load benchmark
├── test/                 # Unit + real HTTP integration tests (node:test)
└── docs/ARCHITECTURE.md  # System diagrams, complexity analysis, and viva guide
```

## Complexity Comparison

| Algorithm | Selection Time | Space | Best For | Key Trade-off |
| --- | --- | --- | --- | --- |
| Round Robin | `O(1)` | `O(1)` | Homogeneous stateless APIs | Ignores slow or heterogeneous nodes |
| Weighted RR (Smooth) | `O(n)` | `O(n)` | Heterogeneous server capacities | Static weights don't react to latency spikes |
| Least Connections | `O(n)` | `O(1)` | Long-lived or variable-cost requests | Still ignores CPU/IO slowdowns before queues build |
| Least Response Time | `O(n)` | `O(1)` | Mixed-latency microservices | Requires warm EWMA samples |
| IP Hash | `O(1)` | `O(1)` | Simple sticky sessions | Node changes remap `~(N-1)/N` clients |
| Consistent Hash Ring | `O(log V)` | `O(V)` | Sharded caches & sticky sessions | Slightly higher setup cost to rebuild ring |

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for sequence diagrams, circuit breaker state transitions, and CS viva preparation notes, and [docs/BENCHMARKS.md](docs/BENCHMARKS.md) for recorded throughput, latency, and key-remapping benchmark results.
