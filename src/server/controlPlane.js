import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listAlgorithms } from '../algorithms/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendProxyTrafficBurst({ proxyPort, count, concurrency, clients, pathName }) {
  return new Promise((resolve) => {
    let launched = 0;
    let completed = 0;
    let ok = 0;
    let failed = 0;
    let rateLimited = 0;
    const perNode = {};
    const startedAt = Date.now();

    const runNext = () => {
      while (launched < count && launched - completed < concurrency) {
        const index = launched;
        launched += 1;
        const clientIp = clients[index % clients.length];

        const req = http.request(
          {
            host: '127.0.0.1',
            port: proxyPort,
            path: pathName,
            method: 'GET',
            headers: {
              'X-Client-Ip': clientIp,
              'X-Session-Key': `session-${clientIp}`,
            },
          },
          (res) => {
            res.resume();
            const node = res.headers['x-backend-node'] || 'none';
            if (res.statusCode === 429) {
              rateLimited += 1;
            } else if (res.statusCode >= 200 && res.statusCode < 400) {
              ok += 1;
              perNode[node] = (perNode[node] || 0) + 1;
            } else {
              failed += 1;
            }
            completed += 1;
            if (completed >= count) {
              resolve({ count, ok, failed, rateLimited, durationMs: Date.now() - startedAt, perNode });
            } else {
              runNext();
            }
          },
        );
        req.on('error', () => {
          failed += 1;
          completed += 1;
          if (completed >= count) {
            resolve({ count, ok, failed, rateLimited, durationMs: Date.now() - startedAt, perNode });
          } else {
            runNext();
          }
        });
        req.end();
      }
    };

    runNext();
  });
}

/**
 * Control plane HTTP server providing:
 *   - REST API (/api/state, /api/algorithms, /api/algorithm, /api/backends/*, /api/rate-limit, /api/traffic/burst, /api/reset)
 *   - Live Server-Sent Events stream (/api/stream)
 *   - Static serving of the Vanilla HTML/CSS/JS dashboard in /public
 */
export class ControlPlane {
  constructor(loadBalancer, cluster, config, autoScaler = null) {
    this.lb = loadBalancer;
    this.cluster = cluster;
    this.config = config;
    this.autoScaler = autoScaler;
    this.sseClients = new Set();
    this.broadcastTimer = null;
    this.nextNodeIndex = 1;

    this.server = http.createServer((req, res) => this._handle(req, res));

    this.lb.on('request', (entry) => {
      this._broadcast('request', entry);
    });
    this.lb.on('event', (event) => {
      this._broadcast('event', event);
    });
  }

  _buildState() {
    const base = this.lb.snapshot();
    const workerMap = new Map(this.cluster.list().map((w) => [w.id, w]));
    return {
      ...base,
      proxyPort: this.config.proxyPort,
      controlPort: this.config.controlPort,
      autoScaler: this.autoScaler ? this.autoScaler.snapshot() : null,
      algorithms: listAlgorithms(),
      backends: base.backends.map((b) => {
        const worker = workerMap.get(b.id);
        return {
          ...b,
          simulatedLatencyMs: worker?.latencyMs ?? 0,
          simulatedErrorRate: worker?.errorRate ?? 0,
          workerHealthy: worker?.healthy ?? b.healthy,
        };
      }),
    };
  }

  _broadcast(eventName, payload) {
    if (!this.sseClients.size) return;
    const message = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.sseClients) {
      res.write(message);
    }
  }

  async start() {
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.config.controlPort, '127.0.0.1', () => {
        this.server.off('error', reject);
        resolve();
      });
    });

    this.broadcastTimer = setInterval(() => {
      this._broadcast('state', this._buildState());
    }, this.config.metrics.sseIntervalMs || 750);
    this.broadcastTimer.unref?.();

    return this.server.address();
  }

  async stop() {
    if (this.broadcastTimer) clearInterval(this.broadcastTimer);
    for (const res of this.sseClients) {
      res.end();
    }
    this.sseClients.clear();
    await new Promise((resolve) => this.server.close(() => resolve()));
  }

  async _handle(req, res) {
    const url = new URL(req.url, `http://127.0.0.1:${this.config.controlPort}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    try {
      if (pathname === '/api/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        res.write(`event: state\ndata: ${JSON.stringify(this._buildState())}\n\n`);
        this.sseClients.add(res);
        req.on('close', () => this.sseClients.delete(res));
        return;
      }

      if (pathname === '/api/state' && req.method === 'GET') {
        return sendJson(res, 200, this._buildState());
      }

      if (pathname === '/api/algorithms' && req.method === 'GET') {
        return sendJson(res, 200, { algorithms: listAlgorithms() });
      }

      if (pathname === '/api/algorithm' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const metadata = this.lb.setAlgorithm(body.algorithm);
        const state = this._buildState();
        this._broadcast('state', state);
        return sendJson(res, 200, { algorithm: metadata, state });
      }

      if (pathname === '/api/rate-limit' && req.method === 'POST') {
        const body = await readJsonBody(req);
        this.lb.rateLimiter.configure(body);
        const state = this._buildState();
        this._broadcast('state', state);
        return sendJson(res, 200, { rateLimiter: state.rateLimiter });
      }

      if (pathname === '/api/autoscaler' && req.method === 'POST') {
        if (!this.autoScaler) {
          return sendJson(res, 404, { error: 'AutoScaler not configured' });
        }
        const body = await readJsonBody(req);
        this.autoScaler.configure(body);
        const state = this._buildState();
        this._broadcast('state', state);
        return sendJson(res, 200, { autoScaler: state.autoScaler, state });
      }

      if (pathname === '/api/reset' && req.method === 'POST') {
        this.lb.resetMetrics();
        const state = this._buildState();
        this._broadcast('state', state);
        return sendJson(res, 200, { ok: true, state });
      }

      if (pathname === '/api/backends' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const id = body.id || `node-extra-${this.nextNodeIndex++}`;
        const zone = body.zone || `ap-south-1${['a', 'b', 'c'][this.nextNodeIndex % 3]}`;
        const weight = Math.max(1, Math.min(20, Number(body.weight) || 2));
        const latencyMs = Math.max(0, Math.min(2000, Number(body.latencyMs ?? 30)));
        const errorRate = Math.min(1, Math.max(0, Number(body.errorRate ?? 0)));

        const spawned = await this.cluster.spawn({
          id,
          host: '127.0.0.1',
          port: Number(body.port) || 0,
          zone,
          latencyMs,
          errorRate,
        });
        this.lb.pool.add({
          id: spawned.id,
          host: spawned.host,
          port: spawned.port,
          zone: spawned.zone,
          weight,
        });
        await this.lb.healthChecker.checkAll();
        const state = this._buildState();
        this._broadcast('state', state);
        return sendJson(res, 201, { backend: spawned, state });
      }

      const backendMatch = pathname.match(/^\/api\/backends\/([^/]+)$/);
      if (backendMatch && req.method === 'PATCH') {
        const id = decodeURIComponent(backendMatch[1]);
        const body = await readJsonBody(req);
        if (!this.lb.pool.get(id)) {
          return sendJson(res, 404, { error: `Backend "${id}" not found` });
        }
        if (body.weight !== undefined) this.lb.pool.setWeight(id, body.weight);
        if (body.manuallyDisabled !== undefined) {
          this.lb.pool.setManuallyDisabled(id, body.manuallyDisabled);
        }
        if (body.resetBreaker) {
          this.lb.pool.get(id).circuitBreaker.reset();
        }
        if (
          body.latencyMs !== undefined ||
          body.errorRate !== undefined ||
          body.healthy !== undefined
        ) {
          this.cluster.configure(id, {
            latencyMs: body.latencyMs,
            errorRate: body.errorRate,
            healthy: body.healthy,
          });
          if (body.healthy !== undefined) {
            await this.lb.healthChecker.checkOne(this.lb.pool.get(id));
          }
        }
        const state = this._buildState();
        this._broadcast('state', state);
        return sendJson(res, 200, { ok: true, state });
      }

      if (backendMatch && req.method === 'DELETE') {
        const id = decodeURIComponent(backendMatch[1]);
        if (this.lb.pool.getAll().length <= 1) {
          return sendJson(res, 400, { error: 'Cannot remove the last remaining backend node' });
        }
        this.lb.pool.remove(id);
        await this.cluster.destroy(id);
        const state = this._buildState();
        this._broadcast('state', state);
        return sendJson(res, 200, { ok: true, state });
      }

      if (pathname === '/api/traffic/burst' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const count = Math.min(200, Math.max(1, Number(body.count) || 24));
        const concurrency = Math.min(32, Math.max(1, Number(body.concurrency) || 6));
        const clientCount = Math.min(50, Math.max(1, Number(body.clients) || 8));
        const clients = Array.from({ length: clientCount }, (_, i) => `10.0.1.${10 + i}`);
        const actualProxyPort = this.lb.server.address()?.port || this.config.proxyPort;
        const summary = await sendProxyTrafficBurst({
          proxyPort: actualProxyPort,
          count,
          concurrency,
          clients,
          pathName: body.path || '/api/order',
        });
        return sendJson(res, 200, summary);
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'API endpoint not found' });
      }

      // Static dashboard assets
      const filePath = pathname === '/' ? '/index.html' : pathname;
      const resolved = path.resolve(PUBLIC_DIR, `.${filePath}`);
      if (!resolved.startsWith(PUBLIC_DIR)) {
        return sendJson(res, 403, { error: 'Forbidden' });
      }
      const data = await fs.readFile(resolved);
      const ext = path.extname(resolved);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(data);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return sendJson(res, 404, { error: 'Not found' });
      }
      return sendJson(res, 500, { error: err.message });
    }
  }
}
