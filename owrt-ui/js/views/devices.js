import { ubus } from '../ubus.js';
import { state } from '../state.js';
import { icon } from '../icons.js';
import {
  escapeHtml,
  formatDuration,
  signalToQuality,
  showToast,
  showConfirm,
  showSheet
} from '../utils.js';

const WOL_HISTORY_KEY = 'owrt_wol_history';

function loadWolHistory() {
  try {
    return JSON.parse(localStorage.getItem(WOL_HISTORY_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveWolMac(mac) {
  const clean = mac.trim().toUpperCase();
  const list = [clean, ...loadWolHistory().filter((x) => x !== clean)].slice(0, 6);
  localStorage.setItem(WOL_HISTORY_KEY, JSON.stringify(list));
}

async function fetchDevicesData() {
  const [clientsRes, wirelessStatus] = await Promise.all([
    ubus.call('owrt.net', 'clients').catch(() => ({ dhcp_leases: [], neighbors: [], static_leases: [] })),
    ubus.call('network.wireless', 'status').catch(() => ({}))
  ]);

  const staticHosts = (clientsRes.static_leases || []).map((h) => ({
    id: h.id || h.mac,
    name: h.name || '',
    mac: String(h.mac || '').toUpperCase(),
    ip: h.ip || '',
    leasetime: h.leasetime || '12h'
  }));

  const staticMacSet = new Set(staticHosts.map((h) => h.mac));

  const assocMap = new Map();
  const radioEntries = [];
  for (const radio of Object.values(wirelessStatus || {})) {
    for (const iface of radio.interfaces || []) {
      if (iface.ifname) {
        radioEntries.push({
          ifname: iface.ifname,
          ssid: iface.config?.ssid || iface.ifname,
          bandHint: radio.config?.band || ''
        });
      }
    }
  }

  for (const entry of radioEntries) {
    const assoc = await ubus.call('iwinfo', 'assoclist', { device: entry.ifname }).catch(() => ({ results: [] }));
    const band = String(entry.bandHint).toLowerCase() === '2g' ? '2.4GHz' : '5GHz';
    for (const sta of assoc.results || []) {
      const mac = String(sta.mac || '').toUpperCase();
      if (!mac) continue;
      assocMap.set(mac, {
        device: entry.ifname,
        ssid: entry.ssid,
        band,
        signal: sta.signal,
        connectedTime: sta.connected_time || 0,
        rxMbps: sta.rx?.rate ? Math.round(sta.rx.rate / 1000) : null,
        txMbps: sta.tx?.rate ? Math.round(sta.tx.rate / 1000) : null
      });
    }
  }

  const map = new Map();
  const ensure = (mac) => {
    const key = mac.toUpperCase();
    if (!map.has(key)) {
      map.set(key, {
        mac: key,
        hostname: '',
        ip: '',
        ipv6: '',
        expires: null,
        wifi: null,
        source: 'wired',
        isStatic: staticMacSet.has(key)
      });
    }
    return map.get(key);
  };

  for (const l of clientsRes.dhcp_leases || []) {
    if (!l.mac) continue;
    const item = ensure(l.mac);
    if (l.hostname) item.hostname = l.hostname;
    if (l.ip) item.ip = l.ip;
    if (typeof l.expires === 'number') item.expires = l.expires;
  }

  for (const n of clientsRes.neighbors || []) {
    if (!n.mac) continue;
    const item = ensure(n.mac);
    if (!item.ip && n.ip && !String(n.ip).includes(':')) {
      item.ip = n.ip;
    } else if (!item.ipv6 && n.ip && String(n.ip).includes(':')) {
      item.ipv6 = n.ip;
    }
  }

  for (const [mac, wifi] of assocMap.entries()) {
    const item = ensure(mac);
    item.wifi = wifi;
    item.source = 'wifi';
  }

  const devices = [...map.values()].sort((a, b) => {
    if (a.source !== b.source) return a.source === 'wifi' ? -1 : 1;
    if (Boolean(a.ip) !== Boolean(b.ip)) return a.ip ? -1 : 1;
    return (a.hostname || a.mac).localeCompare(b.hostname || b.mac);
  });

  return { devices, staticHosts };
}

async function sendWol(mac) {
  const clean = mac.trim().toUpperCase();
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(clean)) {
    showToast('MAC 地址格式無效', 'error');
    return false;
  }
  try {
    const res = await ubus.call('owrt.net', 'wol', { iface: 'br-lan', mac: clean });
    if (res.ok || res.code === 0) {
      saveWolMac(clean);
      showToast(`已喚醒 ${clean}`, 'success');
      return true;
    }
    showToast(res.stderr || '喚醒失敗', 'error');
    return false;
  } catch (err) {
    showToast(err.message || '喚醒失敗', 'error');
    return false;
  }
}

function openManualWolSheet() {
  const history = loadWolHistory();
  showSheet({
    title: '網路喚醒',
    bodyHtml: `
      <form id="wol-form" class="form-stack" style="margin-top:8px;">
        <div>
          <label class="field-label" for="wol-mac">MAC 地址</label>
          <input id="wol-mac" class="input-field mono" placeholder="AA:BB:CC:DD:EE:FF" required />
        </div>
        ${history.length ? `
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            ${history.map((m) => `<button type="button" class="btn-secondary mono" data-pick-mac="${escapeHtml(m)}">${escapeHtml(m)}</button>`).join('')}
          </div>
        ` : ''}
        <div class="modal-actions">
          <button type="button" class="btn-secondary" data-close-modal>取消</button>
          <button type="submit" class="btn-primary">喚醒</button>
        </div>
      </form>
    `,
    onMount: (overlay, close) => {
      const input = overlay.querySelector('#wol-mac');
      overlay.querySelectorAll('[data-pick-mac]').forEach((btn) => {
        btn.addEventListener('click', () => { input.value = btn.dataset.pickMac; });
      });
      overlay.querySelector('#wol-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (await sendWol(input.value)) close();
      });
    }
  });
}

function openStaticHostSheet(preset = {}, onSaved) {
  showSheet({
    title: '固定 IP 綁定',
    bodyHtml: `
      <form id="static-host-form" class="form-stack" style="margin-top:8px;">
        <div>
          <label class="field-label" for="sh-name">主機名稱</label>
          <input id="sh-name" class="input-field" value="${escapeHtml(preset.name || '')}" placeholder="nas" required />
        </div>
        <div>
          <label class="field-label" for="sh-mac">MAC 地址</label>
          <input id="sh-mac" class="input-field mono" value="${escapeHtml(preset.mac || '')}" placeholder="AA:BB:CC:DD:EE:FF" required />
        </div>
        <div>
          <label class="field-label" for="sh-ip">IPv4 位址</label>
          <input id="sh-ip" class="input-field mono" value="${escapeHtml(preset.ip || '')}" placeholder="192.168.10.100" required />
        </div>
        <div>
          <label class="field-label" for="sh-lease">租期</label>
          <input id="sh-lease" class="input-field mono" value="${escapeHtml(preset.leasetime || '12h')}" />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" data-close-modal>取消</button>
          <button type="submit" id="sh-save" class="btn-primary">儲存</button>
        </div>
      </form>
    `,
    onMount: (overlay, close) => {
      overlay.querySelector('#static-host-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = overlay.querySelector('#sh-name').value.trim();
        const mac = overlay.querySelector('#sh-mac').value.trim().toUpperCase();
        const ip = overlay.querySelector('#sh-ip').value.trim();
        const leasetime = overlay.querySelector('#sh-lease').value.trim() || '12h';

        if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) {
          return showToast('MAC 地址格式無效', 'error');
        }
        if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
          return showToast('IP 位址格式無效', 'error');
        }

        const btn = overlay.querySelector('#sh-save');
        btn.disabled = true;
        btn.textContent = '套用中…';
        try {
          const res = await ubus.call('owrt.net', 'lease_set', {
            id: preset.id || '',
            name,
            mac,
            ip,
            leasetime
          });
          if (res.ok === false) throw new Error(res.error || '綁定失敗');
          showToast(`已綁定 ${ip}`, 'success');
          close();
          onSaved();
        } catch (err) {
          showToast(err.message || '綁定失敗', 'error');
          btn.disabled = false;
          btn.textContent = '儲存';
        }
      });
    }
  });
}

export async function renderDevices(root, ctx) {
  root.innerHTML = `<div class="boot-splash" style="min-height:48vh;"><div class="boot-spinner"></div></div>`;
  const { devices, staticHosts } = await fetchDevicesData();
  if (!ctx.isCurrent()) return;
  state.cachedDevices = devices;

  let filter = 'all';
  let query = '';
  let showNeighbors = state.showAllNeighbors;

  const pending = state.pendingAction;
  state.pendingAction = null;
  if (pending === 'filter-wifi') filter = 'wifi';
  if (pending === 'filter-wired') filter = 'wired';
  if (pending === 'filter-all') filter = 'all';

  const getFiltered = () => {
    const base = showNeighbors ? devices : devices.filter((d) => d.ip || d.wifi || d.expires !== null);
    return base.filter((d) => {
      if (filter === 'wifi' && d.source !== 'wifi') return false;
      if (filter === 'wired' && d.source !== 'wired') return false;
      if (!query) return true;
      const q = query.toLowerCase();
      return (
        (d.hostname || '').toLowerCase().includes(q) ||
        (d.ip || '').toLowerCase().includes(q) ||
        d.mac.toLowerCase().includes(q)
      );
    });
  };

  const renderRows = () => {
    const base = showNeighbors ? devices : devices.filter((d) => d.ip || d.wifi || d.expires !== null);
    const wifiCnt = base.filter((d) => d.source === 'wifi').length;
    const wiredCnt = base.filter((d) => d.source === 'wired').length;

    root.querySelector('[data-cnt-all]').textContent = String(base.length);
    root.querySelector('[data-cnt-wifi]').textContent = String(wifiCnt);
    root.querySelector('[data-cnt-wired]').textContent = String(wiredCnt);

    const list = getFiltered();
    const listEl = root.querySelector('#device-list');
    if (!list.length) {
      listEl.innerHTML = `<div class="empty-state">無符合裝置</div>`;
      return;
    }

    listEl.innerHTML = list.map((d) => {
      const q = d.wifi ? signalToQuality(d.wifi.signal) : null;
      const name = d.hostname || d.ip || d.mac;
      return `
        <div class="flat-row intent-scope">
          <div class="flat-row-main">
            ${icon(d.wifi ? 'wifi' : 'devices')}
            <div style="min-width:0;">
              <div class="flat-row-title">${escapeHtml(name)}</div>
              <div class="flat-row-meta">
                ${d.ip ? `<span class="mono">${escapeHtml(d.ip)}</span>` : '<span>IPv6</span>'}
                <span class="mono">${escapeHtml(d.mac)}</span>
                ${d.isStatic ? `<span class="tag-accent">固定</span>` : ''}
                ${d.expires !== null ? `<span class="tabular">${formatDuration(d.expires)}</span>` : ''}
              </div>
            </div>
          </div>

          <div class="flat-row-right">
            ${d.wifi ? `
              <span class="tag-muted">${escapeHtml(d.wifi.band)} · ${escapeHtml(d.wifi.ssid)}</span>
              <span class="signal-bars q-${q.bars}" title="${d.wifi.signal} dBm">
                <span class="${q.bars >= 1 ? 'on' : ''}"></span>
                <span class="${q.bars >= 2 ? 'on' : ''}"></span>
                <span class="${q.bars >= 3 ? 'on' : ''}"></span>
                <span class="${q.bars >= 4 ? 'on' : ''}"></span>
              </span>
              <span class="tag-accent tabular">${d.wifi.signal} dBm</span>
              ${d.wifi.rxMbps ? `<span class="tag-muted tabular">${d.wifi.rxMbps} Mbps</span>` : ''}
            ` : `<span class="tag-muted">有線</span>`}

            <div class="intent-actions">
              ${!d.isStatic && d.ip ? `
                <button type="button" class="btn-secondary" data-bind-ip="${escapeHtml(d.mac)}" data-bind-name="${escapeHtml(d.hostname || '')}" data-bind-ipaddr="${escapeHtml(d.ip)}">
                  ${icon('lock')}
                  <span>固定 IP</span>
                </button>
              ` : ''}
              ${d.wifi ? `
                <button type="button" class="btn-secondary" data-kick-mac="${escapeHtml(d.mac)}" data-kick-dev="${escapeHtml(d.wifi.device)}" data-kick-name="${escapeHtml(name)}">
                  ${icon('x')}
                  <span>斷開</span>
                </button>
              ` : ''}
              <button type="button" class="btn-secondary" data-wol="${escapeHtml(d.mac)}">
                ${icon('bolt')}
                <span>喚醒</span>
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-wol]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        sendWol(btn.dataset.wol);
      });
    });

    listEl.querySelectorAll('[data-bind-ip]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openStaticHostSheet(
          { mac: btn.dataset.bindIp, name: btn.dataset.bindName, ip: btn.dataset.bindIpaddr },
          () => renderDevices(root, ctx)
        );
      });
    });

    listEl.querySelectorAll('[data-kick-mac]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const mac = btn.dataset.kickMac;
        const dev = btn.dataset.kickDev;
        const name = btn.dataset.kickName;
        const ok = await showConfirm({
          title: `斷開 ${name}`,
          message: `將從 ${dev} 中斷並暫時禁止連線 60 秒。`,
          confirmText: '斷開'
        });
        if (!ok) return;
        try {
          await ubus.call(`hostapd.${dev}`, 'del_client', {
            addr: mac.toLowerCase(),
            reason: 5,
            deauth: true,
            ban_time: 60000
          });
          showToast(`已斷開 ${name}`, 'success');
          setTimeout(() => { if (ctx.isCurrent()) renderDevices(root, ctx); }, 1000);
        } catch (err) {
          showToast(err.message || '斷開失敗', 'error');
        }
      });
    });

    ctx.bindIntents();
  };

  root.innerHTML = `
    <section class="page-head intent-scope">
      <h1 class="page-title">${icon('devices')}<span>連線裝置</span></h1>
      <div style="display:flex;align-items:center;gap:12px;">
        <div class="intent-actions">
          <button type="button" class="btn-secondary" id="btn-refresh-devices">${icon('refresh')}<span>重新整理</span></button>
        </div>
        <button type="button" class="btn-primary" id="btn-manual-wol">
          ${icon('bolt')}
          <span>手動喚醒</span>
        </button>
      </div>
    </section>

    <section class="panel" style="margin-bottom:24px;">
      <div class="toolbar">
        <div class="search-box">
          <span class="search-ico">${icon('search')}</span>
          <input id="device-search" class="input-field" type="search" placeholder="搜尋名稱、IP 或 MAC" />
        </div>

        <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;">
          <div class="seg-pills" role="tablist">
            <button type="button" class="seg-pill ${filter === 'all' ? 'active' : ''}" data-filter="all">${icon('devices')}<span>全部</span><span class="tabular" data-cnt-all>0</span></button>
            <button type="button" class="seg-pill ${filter === 'wifi' ? 'active' : ''}" data-filter="wifi">${icon('wifi')}<span>Wi-Fi</span><span class="tabular" data-cnt-wifi>0</span></button>
            <button type="button" class="seg-pill ${filter === 'wired' ? 'active' : ''}" data-filter="wired">${icon('ethernet')}<span>有線</span><span class="tabular" data-cnt-wired>0</span></button>
          </div>

          <label style="display:inline-flex;align-items:center;gap:8px;font-size:14px;color:var(--text-secondary);cursor:pointer;">
            <span>全部鄰居</span>
            <button type="button" role="switch" id="toggle-neighbors" class="ios-switch" aria-checked="${showNeighbors ? 'true' : 'false'}">
              <span class="thumb"></span>
            </button>
          </label>
        </div>
      </div>

      <div id="device-list" class="flat-list"></div>
    </section>

    <section id="sec-static-leases" class="panel intent-scope">
      <div class="section-head">
        <h2 class="section-title">${icon('lock')}<span>靜態 IP 綁定</span></h2>
        <div class="intent-actions">
          <button type="button" class="btn-secondary accent-text" id="btn-add-static">
            ${icon('plus')}
            <span>新增綁定</span>
          </button>
        </div>
      </div>

      <div class="flat-list">
        ${staticHosts.length ? staticHosts.map((h) => `
          <div class="flat-row intent-scope">
            <div class="flat-row-main">
              ${icon('lock')}
              <div style="min-width:0;">
                <div class="flat-row-title">${escapeHtml(h.name || h.mac)}</div>
                <div class="flat-row-meta">
                  <span class="mono">${escapeHtml(h.ip)}</span>
                  <span class="mono">${escapeHtml(h.mac)}</span>
                  <span>${escapeHtml(h.leasetime)}</span>
                </div>
              </div>
            </div>
            <div class="intent-actions">
              <button type="button" class="icon-btn" data-del-static="${escapeHtml(h.id)}" data-del-name="${escapeHtml(h.name || h.ip)}" aria-label="刪除綁定">
                ${icon('trash')}
              </button>
            </div>
          </div>
        `).join('') : `<div class="empty-state">無靜態綁定</div>`}
      </div>
    </section>
  `;

  renderRows();

  if (pending === 'open-wol') {
    openManualWolSheet();
  }

  root.querySelector('#device-search').addEventListener('input', (e) => {
    query = e.target.value.trim();
    renderRows();
  });

  root.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filter = btn.dataset.filter;
      root.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      renderRows();
    });
  });

  root.querySelector('#toggle-neighbors').addEventListener('click', (e) => {
    showNeighbors = !showNeighbors;
    state.showAllNeighbors = showNeighbors;
    e.currentTarget.setAttribute('aria-checked', showNeighbors ? 'true' : 'false');
    renderRows();
  });

  root.querySelector('#btn-manual-wol').addEventListener('click', openManualWolSheet);
  root.querySelector('#btn-refresh-devices').addEventListener('click', () => renderDevices(root, ctx));
  root.querySelector('#btn-add-static').addEventListener('click', () => openStaticHostSheet({}, () => renderDevices(root, ctx)));

  root.querySelectorAll('[data-del-static]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.delStatic;
      const name = btn.dataset.delName;
      const ok = await showConfirm({
        title: `移除綁定 ${name}`,
        message: '將會刪除該裝置的 DHCP 靜態保留設定。',
        confirmText: '刪除'
      });
      if (!ok) return;
      try {
        const res = await ubus.call('owrt.net', 'lease_delete', { id });
        if (res.ok === false) throw new Error(res.error || '移除失敗');
        showToast(`已移除 ${name}`, 'success');
        renderDevices(root, ctx);
      } catch (err) {
        showToast(err.message || '移除失敗', 'error');
      }
    });
  });
}
