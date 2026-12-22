const state = {
  snapshot: null,
  streamTimer: null,
  particles: [],
  algorithmsLoaded: false,
};

const el = {
  streamStatus: document.getElementById('stream-status'),
  proxyAddr: document.getElementById('proxy-addr'),
  algoSelect: document.getElementById('algo-select'),
  algoComplexity: document.getElementById('algo-complexity'),
  algoDesc: document.getElementById('algo-desc'),
  burstSize: document.getElementById('burst-size'),
  rlToggle: document.getElementById('rl-toggle'),
  rlSummary: document.getElementById('rl-summary'),
  btnBurst: document.getElementById('btn-burst'),
  btnStream: document.getElementById('btn-stream'),
  btnReset: document.getElementById('btn-reset'),
  btnAddNode: document.getElementById('btn-add-node'),
  mTotal: document.getElementById('m-total'),
  mRetries: document.getElementById('m-retries'),
  mRps: document.getElementById('m-rps'),
  mRateLimited: document.getElementById('m-rate-limited'),
  mLatency: document.getElementById('m-latency'),
  mP99: document.getElementById('m-p99'),
  mFairness: document.getElementById('m-fairness'),
  mFairnessNote: document.getElementById('m-fairness-note'),
  mErrorRate: document.getElementById('m-error-rate'),
  mErrors: document.getElementById('m-errors'),
  ringInfo: document.getElementById('ring-info'),
  topologySvg: document.getElementById('topology-svg'),
  chartCanvas: document.getElementById('latency-chart'),
  backendsTbody: document.getElementById('backends-tbody'),
  traceTbody: document.getElementById('trace-tbody'),
  asToggle: document.getElementById('as-toggle'),
  asDecision: document.getElementById('as-decision'),
  asBounds: document.getElementById('as-bounds'),
  asRpsNode: document.getElementById('as-rps-node'),
  asUpThreshold: document.getElementById('as-up-threshold'),
  asUpVal: document.getElementById('as-up-val'),
  asDownThreshold: document.getElementById('as-down-threshold'),
  asDownVal: document.getElementById('as-down-val'),
  asEvents: document.getElementById('as-events'),
};

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || 'Request failed');
  }
  return res.json();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAlgorithms(algorithms, activeId) {
  if (!state.algorithmsLoaded && Array.isArray(algorithms)) {
    el.algoSelect.innerHTML = algorithms
      .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.label)}</option>`)
      .join('');
    state.algorithmsLoaded = true;
  }
  el.algoSelect.value = activeId;
  const active = (algorithms || []).find((a) => a.id === activeId);
  if (active) {
    el.algoComplexity.textContent = `${active.timeComplexity} · ${active.spaceComplexity}`;
    el.algoDesc.textContent = active.description;
  }
}

function renderMetrics(snap) {
  const m = snap.metrics;
  el.proxyAddr.textContent = `127.0.0.1:${snap.proxyPort}`;
  el.mTotal.textContent = m.totalRequests.toLocaleString();
  el.mRetries.textContent = `${m.retryCount} retries`;
  el.mRps.innerHTML = `${m.rps.toFixed(1)} <small>req/s</small>`;
  el.mRateLimited.textContent = `${m.rateLimitedCount} rate-limited`;
  el.mLatency.innerHTML = `${m.latency.p50.toFixed(0)} / ${m.latency.p95.toFixed(0)} <small>ms</small>`;
  el.mP99.textContent = `p99: ${m.latency.p99.toFixed(0)} ms · avg ${m.latency.avg.toFixed(0)} ms`;
  el.mFairness.textContent = m.fairness.jainsIndex.toFixed(3);
  el.mFairnessNote.textContent =
    m.fairness.jainsIndex >= 0.95
      ? 'Evenly balanced'
      : m.fairness.jainsIndex >= 0.8
        ? 'Moderately weighted'
        : 'Skewed / affinity';
  el.mErrorRate.textContent = `${m.errorRate.toFixed(1)}%`;
  el.mErrors.textContent = `${m.errorCount} failed`;

  el.rlToggle.checked = snap.rateLimiter.enabled;
  el.rlSummary.textContent = snap.rateLimiter.enabled
    ? `${snap.rateLimiter.capacity} burst / ${snap.rateLimiter.refillPerSecond}/s`
    : 'Off';

  const online = snap.backends.filter((b) => b.available).length;
  el.ringInfo.textContent = snap.consistentHashRingSize
    ? `${online}/${snap.backends.length} online · ${snap.consistentHashRingSize} vnodes`
    : `${online}/${snap.backends.length} nodes online`;
}

function renderBackends(snap) {
  const totalHandled = snap.backends.reduce((sum, b) => sum + b.totalRequests, 0) || 1;
  const rows = snap.backends.map((b) => {
    const sharePct = Math.round((b.totalRequests / totalHandled) * 100);
    const statusBadge = b.manuallyDisabled
      ? '<span class="badge badge-warn">DRAIN</span>'
      : b.healthy
        ? '<span class="badge badge-ok">HEALTHY</span>'
        : '<span class="badge badge-err">DOWN</span>';

    const cb = b.circuitBreaker.state;
    const cbBadge =
      cb === 'CLOSED'
        ? '<span class="badge badge-ok">CLOSED</span>'
        : cb === 'HALF_OPEN'
          ? '<span class="badge badge-warn">HALF_OPEN</span>'
          : `<span class="badge badge-err">OPEN ${Math.ceil(b.circuitBreaker.remainingOpenMs / 1000)}s</span>`;

    return `
      <tr data-id="${escapeHtml(b.id)}">
        <td>
          <div class="mono">${escapeHtml(b.id)}</div>
          <div class="muted mono">:${b.port} · ${escapeHtml(b.zone)}</div>
        </td>
        <td>${statusBadge}</td>
        <td>${cbBadge}</td>
        <td class="mono">${b.activeConnections}</td>
        <td class="share-cell">
          <div class="mono">${b.totalRequests} (${sharePct}%)</div>
          <div class="share-bar-track"><div class="share-bar-fill" style="width:${sharePct}%"></div></div>
        </td>
        <td class="mono">${b.ewmaLatencyMs.toFixed(1)} ms</td>
        <td>
          <input class="inline-range" type="range" min="1" max="8" value="${b.weight}" data-action="weight" aria-label="Weight for ${escapeHtml(b.id)}" />
          <span class="mono">${b.weight}</span>
        </td>
        <td>
          <input class="inline-range" type="range" min="0" max="400" step="10" value="${b.simulatedLatencyMs}" data-action="latency" aria-label="Latency for ${escapeHtml(b.id)}" />
          <span class="mono">${b.simulatedLatencyMs}ms</span>
        </td>
        <td>
          <input class="inline-range" type="range" min="0" max="100" step="10" value="${Math.round(b.simulatedErrorRate * 100)}" data-action="errorRate" aria-label="Fault rate for ${escapeHtml(b.id)}" />
          <span class="mono">${Math.round(b.simulatedErrorRate * 100)}%</span>
        </td>
        <td>
          <div class="row-actions">
            <button class="btn btn-secondary btn-sm" type="button" data-action="toggleHealth">
              ${b.workerHealthy ? 'Fail' : 'Recover'}
            </button>
            <button class="btn btn-ghost btn-sm btn-danger-text" type="button" data-action="remove" ${snap.backends.length <= 1 ? 'disabled' : ''}>
              Remove
            </button>
          </div>
        </td>
      </tr>
    `;
  });

  // Preserve active slider focus during SSE updates
  if (document.activeElement?.closest('#backends-tbody') && document.activeElement.type === 'range') {
    return;
  }
  el.backendsTbody.innerHTML = rows.join('');
}

function renderTrace(snap) {
  const rows = snap.metrics.recentRequests.map((r) => {
    const statusCls =
      r.statusCode === 429 ? 'badge-warn' : r.statusCode >= 200 && r.statusCode < 400 ? 'badge-ok' : 'badge-err';
    return `
      <tr>
        <td class="mono muted">${escapeHtml(r.id)}</td>
        <td class="mono">${escapeHtml(r.clientIp)}</td>
        <td class="mono">${escapeHtml(r.method)} ${escapeHtml(r.path)}</td>
        <td class="mono">${escapeHtml(r.backendId)}</td>
        <td><span class="badge ${statusCls}">${r.statusCode}</span></td>
        <td class="mono">${r.latencyMs.toFixed(1)} ms</td>
        <td class="mono">${r.attempts}</td>
        <td class="muted mono">${escapeHtml(r.algorithm)}</td>
      </tr>
    `;
  });
  el.traceTbody.innerHTML =
    rows.join('') || '<tr><td colspan="8" class="muted">No requests yet. Click "Send 32 Requests" to test the proxy.</td></tr>';
}

function getTopologyCoords(backends) {
  const w = 760;
  const h = 280;
  const client = { x: 86, y: h / 2 };
  const proxy = { x: 320, y: h / 2 };
  const nodeX = 610;
  const count = backends.length;
  const padY = 44;
  const span = h - padY * 2;
  const nodes = backends.map((b, i) => ({
    ...b,
    x: nodeX,
    y: count === 1 ? h / 2 : padY + (span * i) / (count - 1),
  }));
  return { w, h, client, proxy, nodes };
}

function renderTopology(snap) {
  const { client, proxy, nodes } = getTopologyCoords(snap.backends);
  const paths = nodes
    .map((n) => {
      const stroke = !n.available ? '#472a2e' : n.activeConnections > 0 ? '#3b82f6' : '#2f3644';
      const dash = !n.available ? 'stroke-dasharray="5 4"' : '';
      return `<path d="M ${proxy.x + 68} ${proxy.y} C ${proxy.x + 140} ${proxy.y}, ${n.x - 130} ${n.y}, ${n.x - 78} ${n.y}" fill="none" stroke="${stroke}" stroke-width="${n.activeConnections > 0 ? 2.2 : 1.5}" ${dash} />`;
    })
    .join('');

  const nodeBoxes = nodes
    .map((n) => {
      const color = n.manuallyDisabled
        ? '#e0a63b'
        : !n.healthy || n.circuitBreaker.state === 'OPEN'
          ? '#e05d5d'
          : n.circuitBreaker.state === 'HALF_OPEN'
            ? '#e0a63b'
            : '#26b888';
      return `
        <g transform="translate(${n.x - 78}, ${n.y - 22})">
          <rect width="156" height="44" rx="5" fill="#1f232b" stroke="#2f3644" />
          <circle cx="15" cy="22" r="4.5" fill="${color}" />
          <text x="27" y="19" fill="#e6e9ef" font-size="12" font-family="ui-monospace, monospace">${escapeHtml(n.id)}</text>
          <text x="27" y="34" fill="#8e98a8" font-size="11" font-family="ui-monospace, monospace">w=${n.weight} · ${n.totalRequests} req · ${n.ewmaLatencyMs.toFixed(0)}ms</text>
        </g>
      `;
    })
    .join('');

  const particleSvg = state.particles
    .map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.6" fill="${p.color}" opacity="${p.opacity.toFixed(2)}" />`)
    .join('');

  el.topologySvg.innerHTML = `
    <line x1="${client.x + 48}" y1="${client.y}" x2="${proxy.x - 68}" y2="${proxy.y}" stroke="#2f3644" stroke-width="2" />
    ${paths}
    <g transform="translate(${client.x - 48}, ${client.y - 28})">
      <rect width="96" height="56" rx="5" fill="#1f232b" stroke="#2f3644" />
      <text x="48" y="24" text-anchor="middle" fill="#e6e9ef" font-size="12" font-weight="600">Clients</text>
      <text x="48" y="40" text-anchor="middle" fill="#8e98a8" font-size="11" font-family="ui-monospace, monospace">HTTP/1.1</text>
    </g>
    <g transform="translate(${proxy.x - 68}, ${proxy.y - 36})">
      <rect width="136" height="72" rx="6" fill="#1b2638" stroke="#3b82f6" stroke-width="1.5" />
      <text x="68" y="24" text-anchor="middle" fill="#e6e9ef" font-size="13" font-weight="600">EquiFlow L7</text>
      <text x="68" y="42" text-anchor="middle" fill="#9bc0f9" font-size="11" font-family="ui-monospace, monospace">${escapeHtml(snap.algorithm.id)}</text>
      <text x="68" y="57" text-anchor="middle" fill="#8e98a8" font-size="10" font-family="ui-monospace, monospace">:${snap.proxyPort} · ${snap.metrics.rps.toFixed(1)} rps</text>
    </g>
    ${nodeBoxes}
    ${particleSvg}
  `;
}

function spawnParticle(entry) {
  if (!state.snapshot) return;
  const { client, proxy, nodes } = getTopologyCoords(state.snapshot.backends);
  const target = nodes.find((n) => n.id === entry.backendId);
  const color = entry.statusCode === 429 ? '#e0a63b' : entry.statusCode >= 400 ? '#e05d5d' : '#26b888';
  state.particles.push({
    t: 0,
    client,
    proxy,
    target: target || null,
    color,
    x: client.x + 48,
    y: client.y,
    opacity: 1,
  });
  if (state.particles.length > 40) state.particles.shift();
}

function animateParticles() {
  if (state.particles.length) {
    state.particles = state.particles.filter((p) => {
      p.t += 0.045;
      if (p.t < 0.4) {
        const u = p.t / 0.4;
        p.x = p.client.x + 48 + (p.proxy.x - 68 - (p.client.x + 48)) * u;
        p.y = p.client.y;
        p.opacity = 1;
        return true;
      }
      if (!p.target) {
        p.opacity = Math.max(0, 1 - (p.t - 0.4) * 3);
        return p.opacity > 0.05;
      }
      const u = (p.t - 0.4) / 0.6;
      if (u >= 1) return false;
      const x0 = p.proxy.x + 68;
      const y0 = p.proxy.y;
      const x3 = p.target.x - 78;
      const y3 = p.target.y;
      const x1 = p.proxy.x + 140;
      const y1 = y0;
      const x2 = p.target.x - 130;
      const y2 = y3;
      const inv = 1 - u;
      p.x = inv ** 3 * x0 + 3 * inv ** 2 * u * x1 + 3 * inv * u ** 2 * x2 + u ** 3 * x3;
      p.y = inv ** 3 * y0 + 3 * inv ** 2 * u * y1 + 3 * inv * u ** 2 * y2 + u ** 3 * y3;
      p.opacity = 1 - u * 0.2;
      return true;
    });
    if (state.snapshot) renderTopology(state.snapshot);
  }
  requestAnimationFrame(animateParticles);
}

function renderChart(snap) {
  const canvas = el.chartCanvas;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(300, Math.floor(rect.width));
  const height = 240;
  if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
    canvas.width = width * dpr;
    canvas.height = height * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const history = snap.metrics.history || [];
  const pad = { top: 18, right: 42, bottom: 26, left: 42 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  // Horizontal guide lines
  ctx.strokeStyle = '#252a34';
  ctx.lineWidth = 1;
  ctx.font = '11px ui-monospace, monospace';
  const maxLat = Math.max(80, ...history.map((h) => h.p95 || 0), 100);
  const maxRps = Math.max(10, ...history.map((h) => h.rps || 0));

  for (let i = 0; i <= 4; i += 1) {
    const y = pad.top + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();

    const latLabel = Math.round(maxLat * (1 - i / 4));
    ctx.fillStyle = '#758094';
    ctx.textAlign = 'right';
    ctx.fillText(`${latLabel}ms`, pad.left - 6, y + 4);

    const rpsLabel = (maxRps * (1 - i / 4)).toFixed(0);
    ctx.textAlign = 'left';
    ctx.fillText(`${rpsLabel}`, width - pad.right + 6, y + 4);
  }

  if (history.length < 2) {
    ctx.fillStyle = '#758094';
    ctx.textAlign = 'center';
    ctx.fillText('Waiting for traffic samples...', width / 2, height / 2);
    return;
  }

  const drawLine = (values, maxVal, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    values.forEach((v, idx) => {
      const x = pad.left + (plotW * idx) / (history.length - 1);
      const y = pad.top + plotH * (1 - Math.min(1, v / maxVal));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };

  drawLine(history.map((h) => h.rps), maxRps, '#3b82f6');
  drawLine(history.map((h) => h.p95), maxLat, '#e0a63b');
  drawLine(history.map((h) => h.p50), maxLat, '#26b888');
}

function renderAutoScaler(snap) {
  const as = snap.autoScaler;
  if (!as) return;
  el.asToggle.checked = as.enabled;
  el.asBounds.textContent = `${as.activeNodeCount} / [${as.minNodes}..${as.maxNodes}]`;
  el.asRpsNode.textContent = `${Number(as.rpsPerNode || 0).toFixed(1)} req/s`;

  const label = as.enabled ? as.lastDecision : 'OFF';
  el.asDecision.textContent = label;
  el.asDecision.className = !as.enabled
    ? 'badge'
    : label.startsWith('SCALE_UP') || label.startsWith('WATCH_UP')
      ? 'badge badge-warn'
      : label.startsWith('SCALE_DOWN') || label.startsWith('WATCH_DOWN')
        ? 'badge badge-ok'
        : 'badge badge-ok';

  if (document.activeElement !== el.asUpThreshold) {
    el.asUpThreshold.value = as.scaleUpRpsPerNode;
    el.asUpVal.textContent = `${Number(as.scaleUpRpsPerNode).toFixed(1)}/s`;
  }
  if (document.activeElement !== el.asDownThreshold) {
    el.asDownThreshold.value = as.scaleDownRpsPerNode;
    el.asDownVal.textContent = `${Number(as.scaleDownRpsPerNode).toFixed(1)}/s`;
  }

  if (as.events && as.events.length) {
    el.asEvents.innerHTML = as.events
      .slice(0, 4)
      .map((ev) => {
        const t = new Date(ev.timestamp).toLocaleTimeString();
        return `<div>[${t}] <strong>${escapeHtml(ev.type)}</strong> ${ev.fromCount} → ${ev.toCount} (${escapeHtml(ev.nodeId || '-')}) — ${escapeHtml(ev.reason)}</div>`;
      })
      .join('');
  }
}

function renderAll(snap) {
  state.snapshot = snap;
  renderAlgorithms(snap.algorithms, snap.algorithm.id);
  renderMetrics(snap);
  renderAutoScaler(snap);
  renderTopology(snap);
  renderChart(snap);
  renderBackends(snap);
  renderTrace(snap);
}

// Event bindings
el.asToggle.addEventListener('change', async () => {
  const { state: next } = await api('/api/autoscaler', {
    method: 'POST',
    body: JSON.stringify({ enabled: el.asToggle.checked }),
  });
  renderAll(next);
});

el.asUpThreshold.addEventListener('input', () => {
  el.asUpVal.textContent = `${Number(el.asUpThreshold.value).toFixed(1)}/s`;
});
el.asUpThreshold.addEventListener('change', async () => {
  const { state: next } = await api('/api/autoscaler', {
    method: 'POST',
    body: JSON.stringify({ scaleUpRpsPerNode: Number(el.asUpThreshold.value) }),
  });
  renderAll(next);
});

el.asDownThreshold.addEventListener('input', () => {
  el.asDownVal.textContent = `${Number(el.asDownThreshold.value).toFixed(1)}/s`;
});
el.asDownThreshold.addEventListener('change', async () => {
  const { state: next } = await api('/api/autoscaler', {
    method: 'POST',
    body: JSON.stringify({ scaleDownRpsPerNode: Number(el.asDownThreshold.value) }),
  });
  renderAll(next);
});

el.algoSelect.addEventListener('change', async () => {
  const { state: next } = await api('/api/algorithm', {
    method: 'POST',
    body: JSON.stringify({ algorithm: el.algoSelect.value }),
  });
  renderAll(next);
});

el.burstSize.addEventListener('change', () => {
  el.btnBurst.textContent = `Send ${el.burstSize.value} Requests`;
});

el.btnBurst.addEventListener('click', async () => {
  const count = Number(el.burstSize.value) || 32;
  el.btnBurst.disabled = true;
  try {
    await api('/api/traffic/burst', {
      method: 'POST',
      body: JSON.stringify({ count, concurrency: 6, clients: 10 }),
    });
  } finally {
    el.btnBurst.disabled = false;
  }
});

el.btnStream.addEventListener('click', () => {
  if (state.streamTimer) {
    clearInterval(state.streamTimer);
    state.streamTimer = null;
    el.btnStream.textContent = 'Start Load';
    el.btnStream.classList.remove('is-active');
    el.btnStream.setAttribute('aria-pressed', 'false');
  } else {
    const tick = () => {
      api('/api/traffic/burst', {
        method: 'POST',
        body: JSON.stringify({ count: 6, concurrency: 3, clients: 10 }),
      }).catch(() => {});
    };
    tick();
    state.streamTimer = setInterval(tick, 900);
    el.btnStream.textContent = 'Stop Load';
    el.btnStream.classList.add('is-active');
    el.btnStream.setAttribute('aria-pressed', 'true');
  }
});

el.btnReset.addEventListener('click', async () => {
  const { state: next } = await api('/api/reset', { method: 'POST' });
  renderAll(next);
});

el.rlToggle.addEventListener('change', async () => {
  await api('/api/rate-limit', {
    method: 'POST',
    body: JSON.stringify({
      enabled: el.rlToggle.checked,
      capacity: 12,
      refillPerSecond: 4,
    }),
  });
});

el.btnAddNode.addEventListener('click', async () => {
  const { state: next } = await api('/api/backends', {
    method: 'POST',
    body: JSON.stringify({ weight: 2, latencyMs: 30 }),
  });
  renderAll(next);
});

el.backendsTbody.addEventListener('input', (event) => {
  const target = event.target;
  if (target.type !== 'range') return;
  const label = target.nextElementSibling;
  if (!label) return;
  if (target.dataset.action === 'latency') label.textContent = `${target.value}ms`;
  else if (target.dataset.action === 'errorRate') label.textContent = `${target.value}%`;
  else label.textContent = target.value;
});

el.backendsTbody.addEventListener('change', async (event) => {
  const target = event.target;
  const row = target.closest('tr');
  if (!row || !target.dataset.action) return;
  const id = row.dataset.id;
  const payload = {};
  if (target.dataset.action === 'weight') payload.weight = Number(target.value);
  if (target.dataset.action === 'latency') payload.latencyMs = Number(target.value);
  if (target.dataset.action === 'errorRate') payload.errorRate = Number(target.value) / 100;
  if (Object.keys(payload).length) {
    const { state: next } = await api(`/api/backends/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    renderAll(next);
  }
});

el.backendsTbody.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const row = btn.closest('tr');
  if (!row) return;
  const id = row.dataset.id;
  const node = state.snapshot?.backends.find((b) => b.id === id);
  if (!node) return;

  if (btn.dataset.action === 'toggleHealth') {
    const { state: next } = await api(`/api/backends/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ healthy: !node.workerHealthy }),
    });
    renderAll(next);
  } else if (btn.dataset.action === 'remove') {
    const { state: next } = await api(`/api/backends/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    renderAll(next);
  }
});

function connectSSE() {
  const es = new EventSource('/api/stream');
  es.addEventListener('open', () => {
    el.streamStatus.textContent = 'Live SSE';
    el.streamStatus.className = 'status-chip status-live';
  });
  es.addEventListener('state', (e) => {
    renderAll(JSON.parse(e.data));
  });
  es.addEventListener('request', (e) => {
    spawnParticle(JSON.parse(e.data));
  });
  es.addEventListener('error', () => {
    el.streamStatus.textContent = 'Reconnecting';
    el.streamStatus.className = 'status-chip status-offline';
  });
}

window.addEventListener('resize', () => {
  if (state.snapshot) renderChart(state.snapshot);
});

api('/api/state').then(renderAll).catch(() => {});
connectSSE();
requestAnimationFrame(animateParticles);
