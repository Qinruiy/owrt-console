import { ubus } from '../ubus.js';
import { state, pushTrafficPoint } from '../state.js';
import { icon } from '../icons.js';
import {
  escapeHtml,
  formatBytes,
  formatSpeed,
  formatUptime,
  showSheet,
  showToast
} from '../utils.js';

function buildSmoothLine(points, width, height, maxVal) {
  if (points.length < 2) return '';
  const padY = 8;
  const usableH = height - padY * 2;
  const stepX = width / Math.max(1, points.length - 1);

  const coords = points.map((v, i) => ({
    x: +(i * stepX).toFixed(1),
    y: +(height - padY - (Math.min(v, maxVal) / maxVal) * usableH).toFixed(1)
  }));

  let line = `M ${coords[0].x} ${coords[0].y}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const cx = +((p0.x + p1.x) / 2).toFixed(1);
    line += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
  }
  return line;
}

function renderTrafficSvg(history) {
  const w = 640;
  const h = 144;
  const pts = history.length >= 2 ? history : [{ rx: 0, tx: 0 }, { rx: 0, tx: 0 }];
  const peak = Math.max(1024 * 64, ...pts.map((p) => Math.max(p.rx, p.tx))) * 1.15;

  const rxLine = buildSmoothLine(pts.map((p) => p.rx), w, h, peak);
  const txLine = buildSmoothLine(pts.map((p) => p.tx), w, h, peak);

  return `
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <path d="${txLine}" fill="none" stroke="var(--chart-secondary)" stroke-width="1.5" stroke-dasharray="4 4" stroke-linecap="round"/>
      <path d="${rxLine}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>
    </svg>
  `;
}

function pickWanInterface(ifaces = []) {
  const candidates = ifaces.filter((i) => i.interface !== 'loopback' && i.interface !== 'lan' && i.interface !== 'docker');
  return candidates.find((i) => i.up && /^wan/i.test(i.interface))
    || candidates.find((i) => i.up && i.l3_device)
    || ifaces.find((i) => i.interface === 'lan')
    || null;
}

function filterMountPoints(mounts = []) {
  const seenDev = new Set();
  const out = [];
  for (const m of mounts) {
    if (!m.size || m.mount === '/rom' || m.mount === '/dev' || m.mount === '/tmp' || m.mount === '/overlay') continue;
    if (m.mount.startsWith('/opt/docker')) continue;
    if (seenDev.has(m.device)) continue;
    seenDev.add(m.device);
    const used = Math.max(0, m.size - (m.avail ?? m.free ?? 0));
    const pct = Math.min(100, Math.round((used / m.size) * 100));
    out.push({ mount: m.mount, size: m.size, used, pct });
  }
  return out;
}

async function fetchDashboardSnapshot() {
  const [sysInfo, overview, netDevices, ifaceDump] = await Promise.all([
    ubus.call('system', 'info').catch(() => ({})),
    ubus.call('owrt.sys', 'overview').catch(() => ({})),
    ubus.call('network.device', 'status').catch(() => ({})),
    ubus.call('network.interface', 'dump').catch(() => ({ interface: [] }))
  ]);

  const wan = pickWanInterface(ifaceDump.interface || []);
  const wanDev = wan?.l3_device || wan?.device || 'br-lan';
  state.activeWanIface = wan?.interface || 'wan';
  state.activeWanDevice = wanDev;

  const devObj = netDevices[wanDev] || netDevices[wan?.device] || netDevices['br-lan'] || {};
  const rxBytes = Number(devObj?.statistics?.rx_bytes || 0);
  const txBytes = Number(devObj?.statistics?.tx_bytes || 0);
  const now = Date.now();

  let rxRate = 0;
  let txRate = 0;
  if (state.lastNetSample && state.lastNetSample.dev === wanDev) {
    const dt = (now - state.lastNetSample.ts) / 1000;
    if (dt > 0.2) {
      rxRate = rxBytes >= state.lastNetSample.rx ? (rxBytes - state.lastNetSample.rx) / dt : 0;
      txRate = txBytes >= state.lastNetSample.tx ? (txBytes - state.lastNetSample.tx) / dt : 0;
      pushTrafficPoint(rxRate, txRate);
    }
  } else if (state.trafficHistory.length === 0) {
    pushTrafficPoint(0, 0);
  }
  state.lastNetSample = { dev: wanDev, rx: rxBytes, tx: txBytes, ts: now };

  const cpuRaw = overview.cpu || {};
  const cpu = {
    total: Number(cpuRaw.total || 0),
    usr: Number(cpuRaw.user || 0),
    sys: Number(cpuRaw.sys || 0),
    idle: Number(cpuRaw.idle ?? Math.max(0, 100 - Number(cpuRaw.total || 0)))
  };

  const tempEntries = Array.isArray(overview.temps) ? overview.temps : [];
  const cpuEntry = tempEntries.find((t) => t.label === 'CPU' || t.name === 'cpu_thermal');
  const wifiEntries = tempEntries.filter((t) => t !== cpuEntry);

  return {
    board: state.board || {},
    sysInfo,
    cpu,
    temp: {
      cpu: cpuEntry ? Number(cpuEntry.celsius) : null,
      wifi: wifiEntries.map((t) => Number(t.celsius))
    },
    onlineUsers: overview.online_users ?? '--',
    ports: overview.ports || [],
    netDevices,
    mounts: filterMountPoints(overview.mounts || []),
    wan,
    wanDev,
    rxBytes,
    txBytes,
    rxRate,
    txRate
  };
}

function buildMemoryStats(sysInfo) {
  const mem = sysInfo.memory || {};
  const total = mem.total || 1;
  const available = mem.available ?? (mem.free + (mem.cached || 0));
  const used = Math.max(0, total - available);
  const cached = Math.min(mem.cached || 0, Math.max(0, total - used));
  const usedPct = Math.round((used / total) * 100);
  const cachedPct = Math.round((cached / total) * 100);

  const root = sysInfo.root || {};
  const rootTotalBytes = (root.total || 1) * 1024;
  const rootUsedBytes = (root.used || 0) * 1024;
  const rootPct = Math.round((rootUsedBytes / rootTotalBytes) * 100);

  const swap = sysInfo.swap || {};
  const swapTotal = swap.total || 0;
  const swapUsed = Math.max(0, swapTotal - (swap.free || 0));
  const swapPct = swapTotal > 0 ? Math.round((swapUsed / swapTotal) * 100) : 0;

  return { total, used, usedPct, cachedPct, rootTotalBytes, rootUsedBytes, rootPct, swapTotal, swapUsed, swapPct };
}

function renderStorageBarsHtml(mem, mounts) {
  const diskList = mounts.length
    ? mounts
    : [{ mount: '/', used: mem.rootUsedBytes, size: mem.rootTotalBytes, pct: mem.rootPct }];

  return `
    <div>
      <div class="bar-head"><span class="k">${icon('memory')}<span>RAM</span></span><span class="v tabular" data-ram-label>${formatBytes(mem.used)} / ${formatBytes(mem.total)}</span></div>
      <div class="bar-track">
        <div class="bar-seg" data-ram-used style="width:${mem.usedPct}%;"></div>
        <div class="bar-seg muted" data-ram-cache style="width:${mem.cachedPct}%;"></div>
      </div>
    </div>
    ${diskList.map((m) => `
      <div>
        <div class="bar-head"><span class="k mono">${icon('drive')}<span>${escapeHtml(m.mount)}</span></span><span class="v tabular">${formatBytes(m.used)} / ${formatBytes(m.size)}</span></div>
        <div class="bar-track">
          <div class="bar-seg" style="width:${m.pct}%;"></div>
        </div>
      </div>
    `).join('')}
    <div>
      <div class="bar-head"><span class="k">${icon('database')}<span>Swap</span></span><span class="v tabular" data-swap-label>${mem.swapTotal > 0 ? `${formatBytes(mem.swapUsed)} / ${formatBytes(mem.swapTotal)}` : '未啟用'}</span></div>
      <div class="bar-track">
        <div class="bar-seg" data-swap-bar style="width:${mem.swapPct}%;"></div>
      </div>
    </div>
  `;
}

function renderPortsHtml(ports, netDevices) {
  if (!ports.length) return '<div class="tag-muted">無網口資訊</div>';
  return `
    <div class="ports-row">
      ${ports.map((p) => {
        const info = netDevices[p.device] || {};
        const isUp = p.carrier !== undefined ? Boolean(p.carrier) : Boolean(info.carrier ?? info.up);
        const speedNum = p.speed > 0 ? `${p.speed}M` : (isUp && info.speed ? info.speed : '');
        return `
          <div class="port-item">
            <div class="port-head">
              <span class="port-dot ${isUp ? 'up' : ''}"></span>
              <span>${escapeHtml(p.device.toUpperCase())}</span>
            </div>
            <span class="port-speed tabular">${isUp ? escapeHtml(speedNum || '已連線') : '未插線'}</span>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

export async function openProcessesSheet() {
  try {
    const res = await ubus.call('owrt.sys', 'processes');
    const list = res.processes || [];
    showSheet({
      title: `系統進程 (${list.length})`,
      bodyHtml: `
        <div class="search-box" style="max-width:none;margin-bottom:12px;">
          <span class="search-ico">${icon('search')}</span>
          <input id="proc-search" class="input-field" type="search" placeholder="篩選 PID 或指令" />
        </div>
        <div id="proc-list" class="log-viewer" style="max-height:52vh;"></div>
      `,
      onMount: (overlay) => {
        const box = overlay.querySelector('#proc-list');
        const draw = (q = '') => {
          const rows = q
            ? list.filter((p) => `${p.pid} ${p.command}`.toLowerCase().includes(q.toLowerCase()))
            : list;
          box.innerHTML = rows.slice(0, 80).map((p) => `
            <div class="log-line">
              <span class="log-time">${escapeHtml(String(p.pid))}</span>
              <span style="color:var(--accent);margin-right:8px;">${escapeHtml(p.stat || '')} · VSZ ${escapeHtml(String(p.vsz || '0'))}</span>
              <span>${escapeHtml(p.command || '')}</span>
            </div>
          `).join('') || '<div class="empty-state">無符合進程</div>';
        };
        draw();
        overlay.querySelector('#proc-search').addEventListener('input', (e) => draw(e.target.value));
      }
    });
  } catch (err) {
    showToast(err.message || '讀取進程失敗', 'error');
  }
}

export async function openConntrackSheet() {
  try {
    const res = await ubus.call('owrt.sys', 'conntrack', { limit: 300 });
    const list = (res.entries || []).sort((a, b) => (b.bytes || 0) - (a.bytes || 0));
    showSheet({
      title: `連線追蹤 (${res.total || list.length})`,
      bodyHtml: `
        <div class="search-box" style="max-width:none;margin-bottom:12px;">
          <span class="search-ico">${icon('search')}</span>
          <input id="ct-search" class="input-field" type="search" placeholder="篩選來源 IP、目標 IP 或埠" />
        </div>
        <div id="ct-list" class="log-viewer" style="max-height:52vh;"></div>
      `,
      onMount: (overlay) => {
        const box = overlay.querySelector('#ct-list');
        const draw = (q = '') => {
          const rows = q
            ? list.filter((c) => `${c.proto} ${c.src}:${c.sport} ${c.dst}:${c.dport}`.toLowerCase().includes(q.toLowerCase()))
            : list;
          box.innerHTML = rows.slice(0, 100).map((c) => `
            <div class="log-line">
              <span class="log-time">${escapeHtml((c.proto || '').toUpperCase())}</span>
              <span>${escapeHtml(c.src)}:${escapeHtml(String(c.sport || ''))} → ${escapeHtml(c.dst)}:${escapeHtml(String(c.dport || ''))}</span>
              <span style="color:var(--accent);margin-left:8px;">${formatBytes(c.bytes || 0)}</span>
            </div>
          `).join('') || '<div class="empty-state">無符合連線</div>';
        };
        draw();
        overlay.querySelector('#ct-search').addEventListener('input', (e) => draw(e.target.value));
      }
    });
  } catch (err) {
    showToast(err.message || '讀取連線追蹤失敗', 'error');
  }
}

function applySnapshotUpdates(root, snap) {
  const setText = (sel, val) => {
    const el = root.querySelector(sel);
    if (el) el.textContent = val;
  };
  const setHtml = (sel, val) => {
    const el = root.querySelector(sel);
    if (el) el.innerHTML = val;
  };

  setText('[data-uptime]', formatUptime(snap.sysInfo.uptime));
  setText('[data-online-users]', `${snap.onlineUsers} 台在線`);
  setText('[data-rx-rate]', formatSpeed(snap.rxRate));
  setText('[data-tx-rate]', formatSpeed(snap.txRate));
  setText('[data-rx-total]', formatBytes(snap.rxBytes));
  setText('[data-tx-total]', formatBytes(snap.txBytes));
  setHtml('[data-traffic-chart]', renderTrafficSvg(state.trafficHistory));

  const ring = root.querySelector('[data-cpu-ring]');
  if (ring) {
    const circ = 2 * Math.PI * 38;
    ring.style.strokeDashoffset = String(circ * (1 - snap.cpu.total / 100));
  }
  setText('[data-cpu-pct]', `${snap.cpu.total}%`);
  setText('[data-cpu-usr]', `${snap.cpu.usr}%`);
  setText('[data-cpu-sys]', `${snap.cpu.sys}%`);
  setText('[data-cpu-idle]', `${snap.cpu.idle}%`);

  const load = (snap.sysInfo.load || [0, 0, 0]).map((x) => (x / 65536).toFixed(2)).join(' / ');
  setText('[data-sys-load]', load);

  const mem = buildMemoryStats(snap.sysInfo);
  setHtml('[data-storage-bars]', renderStorageBarsHtml(mem, snap.mounts));

  if (snap.temp.cpu !== null) {
    setText('[data-cpu-temp]', `${snap.temp.cpu.toFixed(1)}°C`);
  }
  setHtml('[data-wifi-temps]', snap.temp.wifi.map((t, i) => `
    <div class="kv-item">
      <span class="k">射頻 ${i + 1}</span>
      <span class="v tabular">${t.toFixed(1)}°C</span>
    </div>
  `).join(''));

  setHtml('[data-ports-wrap]', renderPortsHtml(snap.ports, snap.netDevices));
}

export async function renderDashboard(root, ctx) {
  root.innerHTML = `<div class="boot-splash" style="min-height:48vh;"><div class="boot-spinner"></div></div>`;
  const snap = await fetchDashboardSnapshot();
  if (!ctx.isCurrent()) return;

  const mem = buildMemoryStats(snap.sysInfo);
  const wanIp = snap.wan?.['ipv4-address']?.[0]?.address || '--';
  const load = (snap.sysInfo.load || [0, 0, 0]).map((x) => (x / 65536).toFixed(2)).join(' / ');
  const circ = 2 * Math.PI * 38;
  const cpuOffset = circ * (1 - snap.cpu.total / 100);

  root.innerHTML = `
    <section class="page-head intent-scope">
      <h1 class="page-title">${icon('router')}<span>${escapeHtml(snap.board.hostname || 'OWRT')} · ${escapeHtml(snap.board.model || '')}</span></h1>
      <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;">
        <div class="intent-actions">
          <button type="button" class="btn-secondary" id="btn-open-procs">${icon('terminal')}<span>進程</span></button>
          <button type="button" class="btn-secondary" id="btn-open-conntrack">${icon('swap')}<span>連線追蹤</span></button>
        </div>
        <div class="page-meta tabular">
          <span>${icon('clock')}<span data-uptime>${formatUptime(snap.sysInfo.uptime)}</span></span>
          <span>${icon('users')}<span data-online-users>${snap.onlineUsers} 台在線</span></span>
        </div>
      </div>
    </section>

    <div class="bento-grid">
      <article id="sec-traffic" class="panel col-8 intent-scope">
        <div class="section-head">
          <h2 class="section-title">${icon('activity')}<span>即時吞吐</span></h2>
          <span class="tag-accent mono">${escapeHtml(wanIp)}</span>
        </div>

        <div class="speed-pair">
          <div>
            <div class="speed-col-label">${icon('arrowDown')}<span>下行</span></div>
            <div class="speed-col-val accent tabular" data-rx-rate>${formatSpeed(snap.rxRate)}</div>
            <div class="speed-col-sub tabular" data-rx-total>${formatBytes(snap.rxBytes)}</div>
          </div>
          <div>
            <div class="speed-col-label">${icon('arrowUp')}<span>上行</span></div>
            <div class="speed-col-val tabular" data-tx-rate>${formatSpeed(snap.txRate)}</div>
            <div class="speed-col-sub tabular" data-tx-total>${formatBytes(snap.txBytes)}</div>
          </div>
        </div>

        <div class="chart-area" data-traffic-chart>
          ${renderTrafficSvg(state.trafficHistory)}
        </div>
      </article>

      <article id="sec-cpu" class="panel col-4">
        <div class="section-head">
          <h2 class="section-title">${icon('cpu')}<span>處理器</span></h2>
          <span class="section-value mono" data-sys-load>${load}</span>
        </div>

        <div class="ring-row">
          <div class="ring-wrap">
            <svg class="ring-svg" viewBox="0 0 96 96">
              <circle class="ring-track" cx="48" cy="48" r="38"/>
              <circle class="ring-fill" data-cpu-ring cx="48" cy="48" r="38" stroke-dasharray="${circ}" stroke-dashoffset="${cpuOffset}"/>
            </svg>
            <div class="ring-center">
              <span class="ring-pct tabular" data-cpu-pct>${snap.cpu.total}%</span>
            </div>
          </div>

          <div class="kv-list">
            <div class="kv-item"><span class="k">USR</span><span class="v tabular" data-cpu-usr>${snap.cpu.usr}%</span></div>
            <div class="kv-item"><span class="k">SYS</span><span class="v tabular" data-cpu-sys>${snap.cpu.sys}%</span></div>
            <div class="kv-item"><span class="k">IDLE</span><span class="v tabular" data-cpu-idle>${snap.cpu.idle}%</span></div>
          </div>
        </div>
      </article>

      <article id="sec-memory" class="panel col-4">
        <div class="section-head">
          <h2 class="section-title">${icon('drive')}<span>記憶體與儲存</span></h2>
        </div>
        <div class="bar-group" data-storage-bars>
          ${renderStorageBarsHtml(mem, snap.mounts)}
        </div>
      </article>

      <article id="sec-temp" class="panel col-4">
        <div class="section-head">
          <h2 class="section-title">${icon('thermometer')}<span>溫度</span></h2>
        </div>
        <div class="metric-primary tabular" data-cpu-temp>${snap.temp.cpu !== null ? `${snap.temp.cpu.toFixed(1)}°C` : '--'}</div>
        <div class="kv-list" data-wifi-temps>
          ${snap.temp.wifi.map((t, i) => `
            <div class="kv-item">
              <span class="k">射頻 ${i + 1}</span>
              <span class="v tabular">${t.toFixed(1)}°C</span>
            </div>
          `).join('')}
        </div>
      </article>

      <article id="sec-ports" class="panel col-4 intent-scope">
        <div class="section-head">
          <h2 class="section-title">${icon('ethernet')}<span>實體網口</span></h2>
          <div class="intent-actions">
            <button type="button" class="btn-secondary" data-go="network">${icon('wifi')}<span>網路</span></button>
          </div>
        </div>
        <div data-ports-wrap>${renderPortsHtml(snap.ports, snap.netDevices)}</div>
      </article>
    </div>
  `;

  root.querySelectorAll('[data-go]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.navigate(btn.dataset.go));
  });
  root.querySelector('#btn-open-procs').addEventListener('click', openProcessesSheet);
  root.querySelector('#btn-open-conntrack').addEventListener('click', openConntrackSheet);
  ctx.bindIntents();
}

export async function refreshDashboard(root, ctx) {
  try {
    const snap = await fetchDashboardSnapshot();
    if (!ctx.isCurrent()) return;
    applySnapshotUpdates(root, snap);
  } catch {
    // quiet retry on next poll tick
  }
}
