import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createAlgorithm } from '../algorithms/index.js';
import { BackendPool } from './backendPool.js';
import { HealthChecker } from './healthChecker.js';
import { TokenBucketRateLimiter } from './rateLimiter.js';
import { MetricsCollector } from './metrics.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function extractClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  const customIp = req.headers['x-client-ip'];
  if (typeof customIp === 'string' && customIp.trim()) {
    return customIp.trim();
  }
  return req.socket?.remoteAddress?.replace(/^::ffff:/, '') || '127.0.0.1';
}

/**
 * Layer-7 HTTP Reverse Proxy & Load Balancer.
 * Coordinates routing strategy selection, token-bucket rate limiting, active health
 * checks, per-backend circuit breakers, automatic retries with exponential backoff,
 * and structured telemetry events.
 */
export class LoadBalancer extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.pool = new BackendPool(config.initialBackends, config.circuitBreaker);
    this.algorithm = createAlgorithm(config.algorithm, config);
    this.rateLimiter = new TokenBucketRateLimiter(config.rateLimiter);
    this.metrics = new MetricsCollector(config.metrics);
    this.healthChecker = new HealthChecker(this.pool, config.healthCheck, (event) => {
      this.emit('event', { ...event, timestamp: Date.now() });
    });

    this.server = http.createServer((req, res) => this._handleRequest(req, res));
    this.historyTimer = null;
    this.pruneTimer = null;
  }

  setAlgorithm(name) {
    const next = createAlgorithm(name, this.config);
    this.algorithm = next;
    this.emit('event', {
      type: 'algorithm-changed',
      algorithm: next.name,
      timestamp: Date.now(),
    });
    return next.getMetadata();
  }

  getAlgorithmMetadata() {
    return this.algorithm.getMetadata();
  }

  async start() {
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.config.proxyPort, '127.0.0.1', () => {
        this.server.off('error', reject);
        resolve();
      });
    });

    this.healthChecker.start();
    this.historyTimer = setInterval(() => {
      this.metrics.sampleHistory(this.pool.snapshot());
    }, 1000);
    this.historyTimer.unref?.();

    this.pruneTimer = setInterval(() => {
      this.rateLimiter.prune();
    }, 30_000);
    this.pruneTimer.unref?.();

    return this.server.address();
  }

  async stop() {
    this.healthChecker.stop();
    if (this.historyTimer) clearInterval(this.historyTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    await new Promise((resolve) => this.server.close(() => resolve()));
  }

  resetMetrics() {
    this.metrics.reset();
    this.pool.resetStats();
    this.algorithm.reset();
  }

  snapshot() {
    const backends = this.pool.snapshot();
    return {
      algorithm: this.algorithm.getMetadata(),
      rateLimiter: this.rateLimiter.snapshot(),
      retry: this.config.retry,
      backends,
      metrics: this.metrics.snapshot(backends),
      consistentHashRingSize:
        typeof this.algorithm.getRingSnapshot === 'function' ? this.algorithm.getRingSnapshot().length : null,
    };
  }

  async _handleRequest(req, res) {
    const requestId = req.headers['x-request-id'] || crypto.randomUUID().slice(0, 8);
    const clientIp = extractClientIp(req);
    const sessionKey = req.headers['x-session-key'] || clientIp;
    const startedAt = Date.now();
    const algorithmName = this.algorithm.name;

    // 1. Apply token-bucket rate limiter before forwarding upstream
    const rateResult = this.rateLimiter.consume(clientIp);
    if (!rateResult.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil(rateResult.retryAfterMs / 1000));
      const latencyMs = Date.now() - startedAt;
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'Retry-After': String(retryAfterSec),
        'X-Request-Id': requestId,
        'X-RateLimit-Remaining': '0',
      });
      res.end(
        JSON.stringify({
          error: 'Too Many Requests',
          message: `Client ${clientIp} exceeded token bucket rate limit`,
          retryAfterMs: rateResult.retryAfterMs,
          requestId,
        }),
      );
      this._finalizeTelemetry({
        id: requestId,
        method: req.method,
        path: req.url,
        clientIp,
        backendId: null,
        statusCode: 429,
        latencyMs,
        attempts: 1,
        algorithm: algorithmName,
        error: 'rate_limited',
      });
      return;
    }

    // Buffer small request bodies so retries on transient 5xx/connection errors remain idempotent
    let bodyBuffer = Buffer.alloc(0);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try {
        bodyBuffer = await readRequestBody(req);
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid request body', detail: err.message }));
        return;
      }
    }

    const maxAttempts = 1 + (this.config.retry.maxRetries ?? 2);
    const attemptedIds = new Set();
    let lastError = null;
    let lastBackendId = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const eligible = this.pool.getEligible(attemptedIds);
      if (!eligible.length) {
        lastError = lastError || 'No healthy upstream backends available';
        break;
      }

      const backend = this.algorithm.select(eligible, {
        clientIp,
        sessionKey,
        path: req.url,
        method: req.method,
      });

      if (!backend) {
        lastError = 'Routing algorithm returned no backend';
        break;
      }

      attemptedIds.add(backend.id);
      lastBackendId = backend.id;
      this.pool.recordStart(backend);

      const attemptStart = Date.now();
      try {
        const upstream = await this._forwardOnce(req, bodyBuffer, backend, {
          requestId,
          clientIp,
          attempt,
          algorithmName,
        });
        const attemptLatency = Date.now() - attemptStart;

        // Treat 502/503/504 as retryable upstream failures
        if (upstream.statusCode >= 502 && upstream.statusCode <= 504 && attempt < maxAttempts) {
          this.pool.recordFailure(backend, `HTTP ${upstream.statusCode}`);
          lastError = `HTTP ${upstream.statusCode} from ${backend.id}`;
          await sleep(this.config.retry.baseDelayMs * Math.pow(2, attempt - 1));
          continue;
        }

        if (upstream.statusCode >= 500) {
          this.pool.recordFailure(backend, `HTTP ${upstream.statusCode}`);
        } else {
          this.pool.recordSuccess(backend, attemptLatency);
        }

        const totalLatency = Date.now() - startedAt;
        const responseHeaders = {
          ...upstream.headers,
          'x-request-id': requestId,
          'x-backend-node': backend.id,
          'x-backend-port': String(backend.port),
          'x-lb-algorithm': algorithmName,
          'x-lb-attempt': String(attempt),
          'x-ratelimit-remaining': String(rateResult.remaining),
        };
        delete responseHeaders['transfer-encoding'];
        responseHeaders['content-length'] = String(upstream.body.length);

        res.writeHead(upstream.statusCode, responseHeaders);
        res.end(upstream.body);

        this._finalizeTelemetry({
          id: requestId,
          method: req.method,
          path: req.url,
          clientIp,
          backendId: backend.id,
          statusCode: upstream.statusCode,
          latencyMs: totalLatency,
          attempts: attempt,
          algorithm: algorithmName,
        });
        return;
      } catch (err) {
        this.pool.recordFailure(backend, err.message);
        lastError = `${backend.id}: ${err.message}`;
        if (attempt < maxAttempts) {
          await sleep(this.config.retry.baseDelayMs * Math.pow(2, attempt - 1));
        }
      }
    }

    const totalLatency = Date.now() - startedAt;
    res.writeHead(503, {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId,
      'X-LB-Algorithm': algorithmName,
    });
    res.end(
      JSON.stringify({
        error: 'Service Unavailable',
        message: lastError || 'All upstream backends unavailable',
        attempts: attemptedIds.size,
        requestId,
      }),
    );

    this._finalizeTelemetry({
      id: requestId,
      method: req.method,
      path: req.url,
      clientIp,
      backendId: lastBackendId,
      statusCode: 503,
      latencyMs: totalLatency,
      attempts: Math.max(1, attemptedIds.size),
      algorithm: algorithmName,
      error: lastError,
    });
  }

  _forwardOnce(req, bodyBuffer, backend, meta) {
    return new Promise((resolve, reject) => {
      const headers = { ...req.headers };
      headers.host = `${backend.host}:${backend.port}`;
      headers['x-forwarded-for'] = req.headers['x-forwarded-for']
        ? `${req.headers['x-forwarded-for']}, ${meta.clientIp}`
        : meta.clientIp;
      headers['x-forwarded-proto'] = 'http';
      headers['x-request-id'] = meta.requestId;
      headers['x-lb-algorithm'] = meta.algorithmName;
      headers['x-lb-attempt'] = String(meta.attempt);
      if (bodyBuffer.length > 0) {
        headers['content-length'] = String(bodyBuffer.length);
      }

      const proxyReq = http.request(
        {
          host: backend.host,
          port: backend.port,
          path: req.url,
          method: req.method,
          headers,
          timeout: this.config.retry.upstreamTimeoutMs,
        },
        (proxyRes) => {
          const chunks = [];
          proxyRes.on('data', (chunk) => chunks.push(chunk));
          proxyRes.on('end', () => {
            resolve({
              statusCode: proxyRes.statusCode || 502,
              headers: proxyRes.headers,
              body: Buffer.concat(chunks),
            });
          });
          proxyRes.on('error', reject);
        },
      );

      proxyReq.on('timeout', () => {
        proxyReq.destroy(new Error('upstream timeout'));
      });
      proxyReq.on('error', reject);

      if (bodyBuffer.length > 0) {
        proxyReq.write(bodyBuffer);
      }
      proxyReq.end();
    });
  }

  _finalizeTelemetry(entry) {
    this.metrics.recordRequest(entry);
    this.emit('request', entry);
  }
}
