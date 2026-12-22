import http from 'node:http';

/**
 * Active HTTP health checker.
 * Periodically probes GET /health on each backend and transitions its health state
 * using configurable unhealthy/healthy hysteresis thresholds to avoid flapping.
 */
export class HealthChecker {
  constructor(pool, options = {}, onChange = null) {
    this.pool = pool;
    this.intervalMs = options.intervalMs ?? 4000;
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.path = options.path || '/health';
    this.unhealthyThreshold = options.unhealthyThreshold ?? 2;
    this.healthyThreshold = options.healthyThreshold ?? 1;
    this.onChange = onChange;
    this.timer = null;
    this.running = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.checkAll();
    this.timer = setInterval(() => this.checkAll(), this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async checkAll() {
    const backends = this.pool.getAll();
    await Promise.all(backends.map((backend) => this.checkOne(backend)));
  }

  checkOne(backend) {
    return new Promise((resolve) => {
      const started = Date.now();
      let settled = false;

      const finish = (ok, reason) => {
        if (settled) return;
        settled = true;
        backend.lastHealthCheckAt = Date.now();

        const wasHealthy = backend.healthy;
        if (ok) {
          backend.consecutiveHealthFails = 0;
          backend.consecutiveHealthPasses += 1;
          if (!backend.healthy && backend.consecutiveHealthPasses >= this.healthyThreshold) {
            backend.healthy = true;
            this.onChange?.({ type: 'health-up', backendId: backend.id, latencyMs: Date.now() - started });
          }
        } else {
          backend.consecutiveHealthPasses = 0;
          backend.consecutiveHealthFails += 1;
          backend.lastError = reason;
          if (backend.healthy && backend.consecutiveHealthFails >= this.unhealthyThreshold) {
            backend.healthy = false;
            this.onChange?.({ type: 'health-down', backendId: backend.id, reason });
          }
        }

        if (wasHealthy !== backend.healthy) {
          // State changed; callback already fired
        }
        resolve(backend.healthy);
      };

      const req = http.request(
        {
          host: backend.host,
          port: backend.port,
          path: this.path,
          method: 'GET',
          timeout: this.timeoutMs,
        },
        (res) => {
          res.resume();
          if (res.statusCode >= 200 && res.statusCode < 300) {
            finish(true, null);
          } else {
            finish(false, `HTTP ${res.statusCode}`);
          }
        },
      );

      req.on('timeout', () => {
        req.destroy();
        finish(false, 'health check timeout');
      });

      req.on('error', (err) => {
        finish(false, err.message);
      });

      req.end();
    });
  }
}
