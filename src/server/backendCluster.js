import http from 'node:http';
import os from 'node:os';

/**
 * Real multi-port HTTP backend worker cluster used to demonstrate live L7 proxying,
 * heterogeneous server speeds, error injection, and health check failover.
 */
export class BackendCluster {
  constructor() {
    this.workers = new Map();
  }

  async spawn(spec) {
    const state = {
      id: spec.id,
      host: spec.host || '127.0.0.1',
      port: Number(spec.port),
      zone: spec.zone || 'local-a',
      latencyMs: Math.max(0, Number(spec.latencyMs ?? 25)),
      errorRate: Math.min(1, Math.max(0, Number(spec.errorRate ?? 0))),
      healthy: true,
      handledCount: 0,
    };

    const server = http.createServer((req, res) => {
      if (req.url === '/health') {
        if (!state.healthy) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'unhealthy', node: state.id }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', node: state.id, handled: state.handledCount }));
        return;
      }

      if (!state.healthy) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Backend unhealthy', node: state.id }));
        return;
      }

      const jitter = Math.floor((Math.random() - 0.5) * Math.min(18, state.latencyMs * 0.4));
      const delay = Math.max(0, state.latencyMs + jitter);

      setTimeout(() => {
        state.handledCount += 1;

        if (state.errorRate > 0 && Math.random() < state.errorRate) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: 'Simulated upstream failure',
              node: state.id,
              port: state.port,
              zone: state.zone,
            }),
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            node: state.id,
            zone: state.zone,
            port: state.port,
            hostname: os.hostname(),
            method: req.method,
            path: req.url,
            requestId: req.headers['x-request-id'] || null,
            algorithm: req.headers['x-lb-algorithm'] || null,
            forwardedFor: req.headers['x-forwarded-for'] || null,
            simulatedLatencyMs: delay,
            handledByNode: state.handledCount,
            timestamp: new Date().toISOString(),
          }),
        );
      }, delay);
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(state.port, state.host, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const actualPort = server.address().port;
    state.port = actualPort;
    this.workers.set(state.id, { server, state });
    return state;
  }

  async destroy(id) {
    const entry = this.workers.get(id);
    if (!entry) return false;
    this.workers.delete(id);
    await new Promise((resolve) => entry.server.close(() => resolve()));
    return true;
  }

  configure(id, patch = {}) {
    const entry = this.workers.get(id);
    if (!entry) return null;
    if (patch.latencyMs !== undefined) {
      entry.state.latencyMs = Math.max(0, Math.min(2000, Number(patch.latencyMs) || 0));
    }
    if (patch.errorRate !== undefined) {
      entry.state.errorRate = Math.min(1, Math.max(0, Number(patch.errorRate) || 0));
    }
    if (patch.healthy !== undefined) {
      entry.state.healthy = Boolean(patch.healthy);
    }
    return { ...entry.state };
  }

  getState(id) {
    const entry = this.workers.get(id);
    return entry ? { ...entry.state } : null;
  }

  list() {
    return Array.from(this.workers.values()).map(({ state }) => ({ ...state }));
  }

  async stopAll() {
    const ids = Array.from(this.workers.keys());
    await Promise.all(ids.map((id) => this.destroy(id)));
  }
}
