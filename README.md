# EquiFlow — Layer-7 HTTP Load Balancer in JavaScript

[![CI](https://github.com/Ravindra4158/Equilflow/actions/workflows/ci.yml/badge.svg)](https://github.com/Ravindra4158/Equilflow/actions/workflows/ci.yml)

A zero-dependency, production-inspired **Layer-7 HTTP Load Balancer** built in pure Node.js (ESM) demonstrating core distributed systems concepts: interchangeable routing algorithms, consistent hashing with virtual nodes, active health checking, per-backend circuit breakers, horizontal auto-scaling, token-bucket rate limiting, retries with exponential backoff, and live SSE telemetry.

## Features

- **6 Routing Algorithms** (hot-swappable at runtime):
  1. `round-robin` — `O(1)` sequential cycling
  2. `weighted-round-robin` — Nginx Smooth Weighted Round Robin (burst-free interleaving)
  3. `least-connections` — weight-normalized in-flight connection balancing
  4. `least-response-time` — EWMA latency × active connection scoring
  5. `ip-hash` — FNV-1a 32-bit deterministic sticky session routing
  6. `consistent-hash` — virtual-node hash ring with Murmur3 `fmix32` finalizer and `O(log V)` binary search (~`1/N` key remapping)
- **Fault Tolerance, Traffic Control & Auto-Scaling**:
  - Active HTTP `/health` probing with hysteresis thresholds (anti-flapping)
  - Per-backend **Circuit Breaker** (`CLOSED → OPEN → HALF_OPEN`)
  - **Horizontal Auto-Scaler** (`src/core/autoScaler.js`) — spawns real HTTP worker servers as `req/s per node` crosses the scale-up threshold and gracefully drains back down to `1` single node when traffic drops (with hysteresis & cooldowns)
  - Automatic retries on transient `502/503/504`/network errors with exponential backoff
  - Per-client **Token Bucket** rate limiter returning `429 Too Many Requests` with `Retry-After`
  - Standard reverse-proxy headers: `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Request-Id`, `X-Backend-Node`, `X-LB-Algorithm`, `X-LB-Attempt`
- **Live Observability & Control Plane**:
  - Rolling `p50` / `p95` / `p99` latency percentiles and RPS
  - **Jain's Fairness Index** (`(∑xᵢ)² / (n·∑xᵢ²)`) quantifying load distribution balance
  - Real-time Server-Sent Events (SSE) web dashboard with animated routing topology, rolling latency chart, fault injection, auto-scaling controls, and dynamic worker scaling
- **Zero External Dependencies**: Built purely with Node.js core modules (`node:http`, `node:crypto`, `node:events`, `node:test`).

## Quick Start

Requires **Node.js ≥ 20** (tested on Node `v22.23.5`).

```bash
git clone https://github.com/Ravindra4158/Equilflow.git
cd Equilflow

# Start backend worker cluster + L7 proxy (:8080) + control dashboard (:3000)
npm start

# Run all 13 unit & end-to-end integration tests
npm test

# Benchmark all 6 algorithms against a heterogeneous worker cluster
npm run bench

# Custom load profile
BENCH_REQUESTS=300 BENCH_CONCURRENCY=24 npm run bench
```

Open `http://localhost:3000` for the interactive control plane, or send traffic directly to the reverse proxy:

```bash
curl -i http://localhost:8080/api/order
curl -i -H "X-Session-Key: user-42" http://localhost:8080/api/cart
```

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PROXY_PORT` | `8080` | Reverse proxy listening port |
| `CONTROL_PORT` | `3000` | Control plane API & dashboard port |
| `LB_ALGORITHM` | `round-robin` | Initial routing algorithm |
| `BACKEND_BASE_PORT` | `4001` | Base port for spawned worker cluster |

## Control Plane REST & SSE API

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/stream` | Live Server-Sent Events stream (state snapshots + per-request events) |
| `GET` | `/api/state` | Current proxy metrics, pool health, auto-scaler, and recent traces |
| `GET` | `/api/algorithms` | List available routing strategies with complexity metadata |
| `POST` | `/api/algorithm` | Hot-swap active routing algorithm (`{ "algorithm": "least-response-time" }`) |
| `POST` | `/api/autoscaler` | Configure auto-scaler (`enabled`, `minNodes`, `maxNodes`, thresholds) |
| `POST` | `/api/rate-limit` | Configure token-bucket rate limiter (`enabled`, `capacity`, `refillPerSecond`) |
| `POST` | `/api/backends` | Spawn a new backend worker node |
| `PATCH` | `/api/backends/:id` | Update weight, simulated latency, error rate, health, or reset breaker |
| `DELETE` | `/api/backends/:id` | Drain and remove a backend worker node |
| `POST` | `/api/traffic/burst` | Send a controlled concurrent burst (`{ "count": 32, "concurrency": 6 }`) |
| `POST` | `/api/reset` | Reset rolling telemetry counters and circuit breakers |

## Benchmark Highlights

Measured on Node.js `v22.23.5` (Linux `x64`, 4 vCPUs) with a heterogeneous 4-node cluster: `fast-w3` (`10ms, w=3`), `mid-w2` (`25ms, w=2`), `slow-w1` (`60ms, w=1`), `mid-w2b` (`28ms, w=2`).

### High-Concurrency Load (`300` requests, concurrency `24`)

| Algorithm | RPS | p50 | p95 | p99 | Jain's Index | Distribution |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `round-robin` | 568.2 | 32ms | 77ms | 99ms | 1.000 | `75 / 75 / 75 / 75` |
| `weighted-round-robin` | 797.9 | 26ms | 65ms | 71ms | 0.886 | `113 / 75 / 75 / 37` |
| `least-connections` | 920.2 | 17ms | **41ms** | 68ms | 0.602 | `177 / 57 / 51 / 15` |
| `least-response-time` | **1239.7** | **13ms** | 42ms | **66ms** | 0.438 | `221 / 38 / 31 / 10` |
| `ip-hash` | 702.6 | 26ms | 67ms | 70ms | 0.969 | `94 / 56 / 75 / 75` |
| `consistent-hash` | 775.2 | 24ms | 66ms | 71ms | 0.817 | `132 / 75 / 37 / 56` |

- **2.18× higher throughput** with `least-response-time` vs `round-robin` at concurrency 24 (and **2.37×** at concurrency 12).
- **3.47× fewer disrupted sessions** when scaling `3 → 4` nodes: `consistent-hash` remaps **21.67%** of 10,000 keys vs **75.21%** for modulo `ip-hash`.

Full results and analysis: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Algorithm Complexity Comparison

| Algorithm | Selection Time | Space | Best For | Key Trade-off |
| --- | --- | --- | --- | --- |
| Round Robin | `O(1)` | `O(1)` | Homogeneous stateless APIs | Ignores slow or heterogeneous nodes |
| Weighted RR (Smooth) | `O(n)` | `O(n)` | Heterogeneous server capacities | Static weights don't react to latency spikes |
| Least Connections | `O(n)` | `O(1)` | Long-lived or variable-cost requests | Still ignores CPU/IO slowdowns before queues build |
| Least Response Time | `O(n)` | `O(1)` | Mixed-latency microservices | Requires warm EWMA samples |
| IP Hash | `O(1)` | `O(1)` | Simple sticky sessions | Node changes remap `~(N-1)/N` clients |
| Consistent Hash Ring | `O(log V)` | `O(V)` | Sharded caches & sticky sessions | Slightly higher setup cost to rebuild ring |

## Project Structure

```text
Equilflow/
├── src/
│   ├── algorithms/       # 6 interchangeable routing strategies + registry
│   ├── core/             # LoadBalancer, AutoScaler, BackendPool, CircuitBreaker,
│   │                     # HealthChecker, TokenBucketRateLimiter, MetricsCollector
│   ├── server/           # Real multi-port BackendCluster + REST/SSE ControlPlane
│   ├── config.js         # Env-overridable defaults
│   └── index.js          # Entrypoint with graceful SIGINT/SIGTERM shutdown
├── public/               # Vanilla HTML5/CSS/JS live control dashboard
├── scripts/benchmark.js  # Multi-algorithm concurrent load benchmark
├── test/                 # 13 unit + real HTTP integration tests (node:test)
└── docs/
    ├── ARCHITECTURE.md   # Mermaid diagrams, circuit breaker FSM, viva guide
    └── BENCHMARKS.md     # Full throughput, latency, and remapping benchmarks
```

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture diagrams, circuit breaker state machine, evaluation formulas, and 3-minute viva demo script
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md) — Reproducible benchmark tables and takeaways

## License

MIT — see [LICENSE](LICENSE).
