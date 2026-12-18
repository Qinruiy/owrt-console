import { icon } from './icons.js';

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n.toFixed(0)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec) {
  const n = Math.max(0, Number(bytesPerSec) || 0);
  if (n < 1024) return `${n.toFixed(0)} B/s`;
  const units = ['KB/s', 'MB/s', 'GB/s'];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatUptime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小時 ${m}分`;
  if (h > 0) return `${h}小時 ${m}分`;
  return `${m}分 ${s % 60}秒`;
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (s >= 86400) return `${Math.floor(s / 86400)}天 ${Math.floor((s % 86400) / 3600)}時`;
  if (s >= 3600) return `${Math.floor(s / 3600)}時 ${Math.floor((s % 3600) / 60)}分`;
  if (s >= 60) return `${Math.floor(s / 60)}分`;
  return `${s}秒`;
}

export function formatLogTime(ms) {
  if (!ms) return '';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '';
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function parseCpuUsage(str = '') {
  const usr = Number((str.match(/USR:\s*(\d+)%/i) || [])[1] || 0);
  const sys = Number((str.match(/SYS:\s*(\d+)%/i) || [])[1] || 0);
  const hwe = Number((str.match(/HWE:\s*(\d+)%/i) || [])[1] || 0);
  const ecmTotal = Number((str.match(/ECM:.*?total\s+(\d+)/i) || [])[1] || 0);
  const fallbackPct = Number((str.match(/^(\d+(?:\.\d+)?)%/) || [])[1] || 0);
  const total = Math.min(100, (usr + sys + hwe) || Math.round(fallbackPct));
  return { usr, sys, hwe, total, ecmTotal, raw: str };
}

export function parseTempInfo(str = '') {
  const cpuMatch = str.match(/CPU:\s*([\d.]+)/i);
  const wifiPart = str.split(/WiFi:/i)[1] || '';
  const wifiTemps = [...wifiPart.matchAll(/([\d.]+)\s*°?C/gi)].map((m) => Number(m[1]));
  const cpu = cpuMatch ? Number(cpuMatch[1]) : null;
  return { cpu, wifi: wifiTemps, raw: str };
}

export function tempSeverity(val) {
  if (val === null || Number.isNaN(val)) return 'emerald';
  if (val >= 78) return 'rose';
  if (val >= 65) return 'amber';
  return 'emerald';
}

export function signalToQuality(dbm) {
  if (typeof dbm !== 'number' || Number.isNaN(dbm)) return { bars: 0, label: '未知' };
  if (dbm >= -55) return { bars: 4, label: '極佳' };
  if (dbm >= -67) return { bars: 3, label: '良好' };
  if (dbm >= -78) return { bars: 2, label: '一般' };
  return { bars: 1, label: '較弱' };
}

export function showToast(message, type = 'info', duration = 3200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const ico = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'bolt';
  el.innerHTML = `${icon(ico)}<span>${escapeHtml(message)}</span>`;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 240);
  }, duration);
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  const overlay = root.querySelector('.modal-overlay');
  if (!overlay) {
    root.innerHTML = '';
    return;
  }
  overlay.classList.remove('open');
  setTimeout(() => { root.innerHTML = ''; }, 220);
}

export function showSheet({ title, bodyHtml, onMount }) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-overlay" role="dialog" aria-modal="true">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="modal-title">${escapeHtml(title)}</h3>
          <button type="button" class="icon-btn" data-close-modal aria-label="關閉">${icon('x')}</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;
  const overlay = root.querySelector('.modal-overlay');
  requestAnimationFrame(() => overlay.classList.add('open'));
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-close-modal]')) {
      closeModal();
    }
  });
  if (typeof onMount === 'function') {
    onMount(overlay, closeModal);
  }
}

export function showConfirm({ title, message, confirmText = '確認', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    if (!root) return resolve(false);
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(val);
    };

    root.innerHTML = `
      <div class="modal-overlay" role="dialog" aria-modal="true">
        <div class="modal-box">
          <div class="modal-head">
            <h3 class="modal-title">${escapeHtml(title)}</h3>
            <button type="button" class="icon-btn" data-cancel aria-label="關閉">${icon('x')}</button>
          </div>
          <p style="color: var(--text-secondary); font-size: 14px; line-height: 1.6;">${escapeHtml(message)}</p>
          <div class="modal-actions">
            <button type="button" class="btn-secondary" data-cancel>${escapeHtml(cancelText)}</button>
            <button type="button" class="btn-primary" data-confirm>${escapeHtml(confirmText)}</button>
          </div>
        </div>
      </div>
    `;
    const overlay = root.querySelector('.modal-overlay');
    requestAnimationFrame(() => overlay.classList.add('open'));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || e.target.closest('[data-cancel]')) finish(false);
      if (e.target.closest('[data-confirm]')) finish(true);
    });
  });
}
