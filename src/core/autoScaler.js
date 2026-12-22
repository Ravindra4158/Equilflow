/**
 * Horizontal Auto-Scaler Controller with hysteresis, cooldowns, and graceful drain.
 *
 * Evaluates load as:
 *   loadPerNode = currentRps / activeNodeCount
 *
 * Rules:
 *   - SCALE_UP:   if loadPerNode >= scaleUpRpsPerNode for `scaleUpConsecutive` ticks
 *                 AND activeNodeCount < maxNodes AND scale-up cooldown elapsed
 *   - SCALE_DOWN: if loadPerNode <= scaleDownRpsPerNode for `scaleDownConsecutive` ticks
 *                 AND activeNodeCount > minNodes AND scale-down cooldown elapsed
 *
 * Note: Separate scale-up/scale-down thresholds and cooldown timers prevent flapping
 * (oscillation) when traffic hovers near a boundary.
 */
export class AutoScaler {
  constructor({ pool, cluster, healthChecker, metrics, options = {}, onChange = null }) {
    this.pool = pool;
    this.cluster = cluster;
    this.healthChecker = healthChecker;
    this.metrics = metrics;
    this.onChange = onChange;

    this.config = {
      enabled: Boolean(options.enabled ?? false),
      minNodes: Math.max(1, Number(options.minNodes) || 1),
      maxNodes: Math.max(1, Number(options.maxNodes) || 8),
      scaleUpRpsPerNode: Math.max(0.5, Number(options.scaleUpRpsPerNode) || 6),
      scaleDownRpsPerNode: Math.max(0, Number(options.scaleDownRpsPerNode) || 1.5),
      evaluationIntervalMs: Math.max(250, Number(options.evaluationIntervalMs) || 1000),
      scaleUpCooldownMs: Math.max(0, Number(options.scaleUpCooldownMs) ?? 2500),
      scaleDownCooldownMs: Math.max(0, Number(options.scaleDownCooldownMs) ?? 4000),
      scaleUpConsecutive: Math.max(1, Number(options.scaleUpConsecutive) || 2),
      scaleDownConsecutive: Math.max(1, Number(options.scaleDownConsecutive) || 3),
      drainTimeoutMs: Math.max(0, Number(options.drainTimeoutMs) ?? 1500),
      defaultWeight: Math.max(1, Number(options.defaultWeight) || 2),
      defaultLatencyMs: Math.max(0, Number(options.defaultLatencyMs ?? 28)),
    };

    this.now = options.now || (() => Date.now());
    this.timer = null;
    this.busy = false;
    this.upStreak = 0;
    this.downStreak = 0;
    this.lastScaleAt = 0;
    this.nextNodeSeq = 1;
    this.lastRpsPerNode = 0;
    this.lastDecision = 'IDLE';
    this.events = [];
    this.drainingIds = new Set();
  }

  _recordEvent(type, fromCount, toCount, rpsPerNode, reason, nodeId = null) {
    const entry = {
      timestamp: this.now(),
      type,
      fromCount,
      toCount,
      nodeId,
      rpsPerNode: Number(rpsPerNode.toFixed(2)),
      reason,
    };
    this.lastDecision = type;
    this.events.unshift(entry);
    if (this.events.length > 25) this.events.pop();
    this.onChange?.(entry);
    return entry;
  }

  configure(patch = {}) {
    const c = this.config;
    if (patch.enabled !== undefined) c.enabled = Boolean(patch.enabled);
    if (patch.minNodes !== undefined) c.minNodes = Math.max(1, Number(patch.minNodes) || 1);
    if (patch.maxNodes !== undefined) c.maxNodes = Math.max(c.minNodes, Number(patch.maxNodes) || c.minNodes);
    if (c.maxNodes < c.minNodes) c.maxNodes = c.minNodes;
    if (patch.scaleUpRpsPerNode !== undefined) {
      c.scaleUpRpsPerNode = Math.max(0.5, Number(patch.scaleUpRpsPerNode) || 0.5);
    }
    if (patch.scaleDownRpsPerNode !== undefined) {
      c.scaleDownRpsPerNode = Math.max(0, Number(patch.scaleDownRpsPerNode) || 0);
    }
    if (patch.scaleUpCooldownMs !== undefined) c.scaleUpCooldownMs = Math.max(0, Number(patch.scaleUpCooldownMs));
    if (patch.scaleDownCooldownMs !== undefined) c.scaleDownCooldownMs = Math.max(0, Number(patch.scaleDownCooldownMs));
    if (patch.scaleUpConsecutive !== undefined) c.scaleUpConsecutive = Math.max(1, Number(patch.scaleUpConsecutive));
    if (patch.scaleDownConsecutive !== undefined) c.scaleDownConsecutive = Math.max(1, Number(patch.scaleDownConsecutive));

    this.upStreak = 0;
    this.downStreak = 0;
    return this.snapshot();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.evaluate().catch(() => {});
    }, this.config.evaluationIntervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  _activeNodes() {
    return this.pool.getAll().filter((n) => !this.drainingIds.has(n.id));
  }

  async _getCurrentRps() {
    if (typeof this.metrics.getCurrentRps === 'function') {
      return this.metrics.getCurrentRps();
    }
    return this.metrics.snapshot(this.pool.snapshot()).rps;
  }

  async evaluate() {
    if (!this.config.enabled || this.busy) {
      return null;
    }

    const active = this._activeNodes();
    const count = active.length;
    if (count === 0) return null;

    const rps = await this._getCurrentRps();
    const rpsPerNode = rps / count;
    this.lastRpsPerNode = Number(rpsPerNode.toFixed(2));
    const now = this.now();

    if (rpsPerNode >= this.config.scaleUpRpsPerNode && count < this.config.maxNodes) {
      this.upStreak += 1;
      this.downStreak = 0;
      const cooldownOk = this.lastScaleAt === 0 || now - this.lastScaleAt >= this.config.scaleUpCooldownMs;
      if (this.upStreak >= this.config.scaleUpConsecutive && cooldownOk) {
        this.upStreak = 0;
        this.lastScaleAt = now;
        return this.scaleUp(
          rpsPerNode,
          `Avg ${rpsPerNode.toFixed(1)} req/s/node >= ${this.config.scaleUpRpsPerNode} threshold`,
        );
      }
      this.lastDecision = `WATCH_UP (${this.upStreak}/${this.config.scaleUpConsecutive})`;
      return null;
    }

    if (rpsPerNode <= this.config.scaleDownRpsPerNode && count > this.config.minNodes) {
      this.downStreak += 1;
      this.upStreak = 0;
      const cooldownOk = this.lastScaleAt === 0 || now - this.lastScaleAt >= this.config.scaleDownCooldownMs;
      if (this.downStreak >= this.config.scaleDownConsecutive && cooldownOk) {
        this.downStreak = 0;
        this.lastScaleAt = now;
        return this.scaleDown(
          rpsPerNode,
          `Avg ${rpsPerNode.toFixed(1)} req/s/node <= ${this.config.scaleDownRpsPerNode} threshold`,
        );
      }
      this.lastDecision = `WATCH_DOWN (${this.downStreak}/${this.config.scaleDownConsecutive})`;
      return null;
    }

    this.upStreak = 0;
    this.downStreak = 0;
    this.lastDecision = 'STEADY';
    return null;
  }

  async scaleUp(rpsPerNode = this.lastRpsPerNode, reason = 'Manual scale-up') {
    this.busy = true;
    try {
      const before = this._activeNodes().length;
      const seq = this.nextNodeSeq++;
      const id = `node-auto-${seq}`;
      const zones = ['ap-south-1a', 'ap-south-1b', 'ap-south-1c'];
      const zone = zones[seq % zones.length];

      const worker = await this.cluster.spawn({
        id,
        host: '127.0.0.1',
        port: 0,
        zone,
        latencyMs: this.config.defaultLatencyMs,
        errorRate: 0,
      });

      this.pool.add({
        id: worker.id,
        host: worker.host,
        port: worker.port,
        zone: worker.zone,
        weight: this.config.defaultWeight,
        healthy: true,
      });

      if (this.healthChecker) {
        await this.healthChecker.checkOne(this.pool.get(worker.id));
      }

      return this._recordEvent('SCALE_UP', before, before + 1, rpsPerNode, reason, worker.id);
    } finally {
      this.busy = false;
    }
  }

  async scaleDown(rpsPerNode = this.lastRpsPerNode, reason = 'Manual scale-down') {
    this.busy = true;
    try {
      const active = this._activeNodes();
      if (active.length <= this.config.minNodes) return null;

      // Prefer removing auto-spawned nodes first, then the node with fewest active connections
      const candidate = [...active].sort((a, b) => {
        const aAuto = a.id.startsWith('node-auto-') ? 0 : 1;
        const bAuto = b.id.startsWith('node-auto-') ? 0 : 1;
        if (aAuto !== bAuto) return aAuto - bAuto;
        return a.activeConnections - b.activeConnections;
      })[0];

      if (!candidate) return null;

      const before = active.length;
      this.drainingIds.add(candidate.id);
      this.pool.setManuallyDisabled(candidate.id, true);

      // Graceful connection drain before tearing down the HTTP worker
      const deadline = Date.now() + this.config.drainTimeoutMs;
      while (candidate.activeConnections > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }

      this.pool.remove(candidate.id);
      this.drainingIds.delete(candidate.id);
      await this.cluster.destroy(candidate.id);

      return this._recordEvent('SCALE_DOWN', before, before - 1, rpsPerNode, reason, candidate.id);
    } finally {
      this.busy = false;
    }
  }

  snapshot() {
    const activeCount = this._activeNodes().length;
    return {
      ...this.config,
      activeNodeCount: activeCount,
      drainingCount: this.drainingIds.size,
      rpsPerNode: this.lastRpsPerNode,
      upStreak: this.upStreak,
      downStreak: this.downStreak,
      lastDecision: this.lastDecision,
      events: this.events.slice(0, 12),
    };
  }
}
