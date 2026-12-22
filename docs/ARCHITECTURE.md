# EquiFlow System Architecture & Design Notes

## High-Level Data Flow

```mermaid
flowchart LR
  C["Clients (HTTP/1.1)"] --> RL["Token Bucket Rate Limiter"]
  RL -->|429 if empty| C
  RL -->|allowed| ALG["Routing Algorithm\n(RR / SWRR / LC / LRT / IP / CH)"]
  ALG --> POOL["Backend Pool\n(Health + Circuit Breaker)"]
  POOL --> B1["node-alpha :4001 (w=3)"]
  POOL --> B2["node-beta :4002 (w=2)"]
  POOL --> B3["node-gamma :4003 (w=1)"]
  POOL --> B4["node-delta :4004 (w=2)"]
  HC["Active Health Checker\nGET /health"] -.probes.-> B1 & B2 & B3 & B4
  ALG & POOL & RL --> MET["Metrics Collector\n(p50/p95/p99, Jain's Index)"]
  MET --> SSE["Control Plane API & SSE\n:3000"]
```

## Circuit Breaker State Machine

```mermaid
stateDiagram-v2
  [*] --> CLOSED
  CLOSED --> OPEN: consecutiveFailures >= threshold
  OPEN --> HALF_OPEN: cooldown elapsed
  HALF_OPEN --> CLOSED: consecutiveSuccesses >= threshold
  HALF_OPEN --> OPEN: probe fails
```

Why this matters: active health checks detect dead servers every few seconds, while the circuit breaker reacts *synchronously* to live request failures to protect tail latency (`p95`/`p99`) and prevent retry storms against a degraded upstream.

## Quantitative Evaluation Metrics

1. **Latency Percentiles (`p50`, `p95`, `p99`)**: Derived from a bounded sliding window of the most recent 500 request durations. Mean latency hides tail spikes; `p95`/`p99` expose slow-node degradation.
2. **Jain's Fairness Index**:
   $$J(x_1, \dots, x_n) = \frac{(\sum_{i=1}^n x_i)^2}{n \sum_{i=1}^n x_i^2}$$
   - `1.000` means perfectly uniform load distribution (expected under Round Robin).
   - Lower values under Weighted RR or Least Response Time are *intentional*—they show traffic shifting toward stronger or faster nodes.
3. **Key Remapping Ratio** (Consistent Hash vs. Modulo Hash):
   - Adding a 4th node to a 3-node cluster remaps ~75% of keys with `hash(key) % N`, causing massive cache misses.
   - Consistent hashing with virtual nodes remaps only ~25% (`1/N`) of keys.

## Suggested 3-Minute Live Demo Script (Viva / Presentation)

1. **Baseline Uniformity**: Keep `round-robin`, click *Send 32 Requests* → point out Jain's Fairness ≈ `1.000`, equal bar heights, and `X-Backend-Node` headers rotating in the trace table.
2. **Heterogeneous Speeds**: Drag `node-gamma` latency to `350ms` and switch to `least-response-time` → run a burst and show `p95` latency dropping as traffic steers away from the slow node.
3. **Fault Tolerance & Circuit Breaker**: Set `node-alpha` Fault % to `100%` (or click *Fail*) → send requests → watch retries succeed transparently on healthy nodes (`attempts: 2`) and `node-alpha` transition to `OPEN`.
4. **Rate Limiting**: Toggle *Rate Limit* ON and send 32 requests → show `429 Too Many Requests` responses protecting upstream capacity.
5. **Dynamic Horizontal Scaling**: Click *+ Add Worker* and watch the topology SVG and pool update live without dropping traffic.
6. **Quantitative Comparison**: Run `npm run bench` in the terminal to present reproducible benchmark numbers across all 6 algorithms.
