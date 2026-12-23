# EquiFlow Benchmark Results

Reproducible benchmark results generated on **2026-12-23** using `npm run bench` ([`scripts/benchmark.js`](../scripts/benchmark.js)) and a key-remapping simulation comparing Consistent Hashing vs. Modulo IP Hashing.

## Test Environment

| Property | Value |
| --- | --- |
| Node.js | `v22.23.5` |
| Platform / Arch | `linux` / `x64` |
| CPUs | 4 cores |
| Memory | 16.8 GB |
| Cluster Profile | Heterogeneous 4-node pool: `fast-w3` (`10ms`, `w=3`), `mid-w2` (`25ms`, `w=2`), `slow-w1` (`60ms`, `w=1`), `mid-w2b` (`28ms`, `w=2`) |

---

## 1. Standard Load (`120` requests, concurrency `12`)

```bash
npm run bench
```

| Algorithm | RPS | p50 | p95 | p99 | Jain's Index | Distribution |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `round-robin` | 286.4 | 29ms | 73ms | 102ms | 1.000 | `fast-w3:30 mid-w2:30 mid-w2b:30 slow-w1:30` |
| `weighted-round-robin` | 398.7 | 26ms | 64ms | 69ms | 0.889 | `fast-w3:45 mid-w2:30 mid-w2b:30 slow-w1:15` |
| `least-connections` | 468.8 | 14ms | 55ms | 67ms | 0.636 | `fast-w3:68 mid-w2:23 mid-w2b:21 slow-w1:8` |
| `least-response-time` | **678.0** | **12ms** | **32ms** | **63ms** | 0.417 | `fast-w3:91 mid-w2:14 mid-w2b:12 slow-w1:3` |
| `ip-hash` | 338.0 | 26ms | 66ms | 70ms | 0.974 | `fast-w3:37 mid-w2:23 mid-w2b:30 slow-w1:30` |
| `consistent-hash` | 394.7 | 23ms | 65ms | 69ms | 0.823 | `fast-w3:52 mid-w2:31 mid-w2b:15 slow-w1:22` |

## 2. High-Concurrency Load (`300` requests, concurrency `24`)

```bash
BENCH_REQUESTS=300 BENCH_CONCURRENCY=24 npm run bench
```

| Algorithm | RPS | p50 | p95 | p99 | Jain's Index | Distribution |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `round-robin` | 568.2 | 32ms | 77ms | 99ms | 1.000 | `fast-w3:75 mid-w2:75 mid-w2b:75 slow-w1:75` |
| `weighted-round-robin` | 797.9 | 26ms | 65ms | 71ms | 0.886 | `fast-w3:113 mid-w2:75 mid-w2b:75 slow-w1:37` |
| `least-connections` | 920.2 | 17ms | **41ms** | 68ms | 0.602 | `fast-w3:177 mid-w2:57 mid-w2b:51 slow-w1:15` |
| `least-response-time` | **1239.7** | **13ms** | 42ms | **66ms** | 0.438 | `fast-w3:221 mid-w2:38 mid-w2b:31 slow-w1:10` |
| `ip-hash` | 702.6 | 26ms | 67ms | 70ms | 0.969 | `fast-w3:94 mid-w2:56 mid-w2b:75 slow-w1:75` |
| `consistent-hash` | 775.2 | 24ms | 66ms | 71ms | 0.817 | `fast-w3:132 mid-w2:75 mid-w2b:37 slow-w1:56` |

## 3. Session Key Remapping: Consistent Hash vs. Modulo IP Hash (`3 → 4` nodes)

Scaling a 3-node cluster (`node-1`, `node-2`, `node-3`, equal weight `2`) to 4 nodes by adding `node-4`. Consistent Hash Ring uses `120` virtual nodes per backend with FNV-1a + Murmur3 `fmix32` avalanche finalization.

| Keys Tested | Consistent Hash Remapped | Modulo IP Hash Remapped | Theoretical (`1/N` vs `(N-1)/N`) | 4-Node Consistent Hash Distribution |
| ---: | ---: | ---: | --- | --- |
| 1,000 | **229 (22.90%)** | 755 (75.50%) | 25% vs 75% | `node-1:272, node-2:266, node-3:233, node-4:229` |
| 10,000 | **2,167 (21.67%)** | 7,521 (75.21%) | 25% vs 75% | `node-1:2924, node-2:2707, node-3:2202, node-4:2167` |

---

## Key Takeaways

- **Uniformity vs. Throughput Trade-off**: `round-robin` achieves perfect fairness (`Jain = 1.000`) but hits the lowest throughput because it sends 25% of traffic to the `60ms` slow node.
- **Latency-Aware Routing Wins Under Heterogeneity**: `least-response-time` delivers **2.37×** higher RPS than `round-robin` at concurrency 12 (`678.0` vs `286.4`) and **2.18×** higher RPS at concurrency 24 (`1239.7` vs `568.2`), cutting `p50` latency by more than half.
- **Exact Proportionality**: `weighted-round-robin` distributes requests in the exact configured ratio (`3:2:2:1` → `45:30:30:15` out of 120 requests).
- **Minimal Cache Disruption**: When scaling from 3 to 4 nodes, `consistent-hash` remaps only **~21.7%** of keys versus **~75.2%** for modulo `ip-hash` — a **3.47× reduction** in disrupted sessions/cache entries.
