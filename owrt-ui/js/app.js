import { ubus } from './ubus.js';
import { state, resetSessionState } from './state.js';
import { icon } from './icons.js';
import { initDesktopMenu } from './menu.js';
import { escapeHtml, showToast } from './utils.js';
import { renderLogin } from './views/login.js';
import { renderDashboard, refreshDashboard } from './views/dashboard.js';
import { renderDevices } from './views/devices.js';
import { renderNetwork } from './views/network.js';
import { renderServices, openPasswordSheet } from './views/services.js';

const TABS = [
  { id: 'overview', label: '總覽', icon: 'dashboard' },
  { id: 'devices', label: '裝置', icon: 'devices' },
  { id: 'network', label: '網路', icon: 'wifi' },
  { id: 'services', label: '服務', icon: 'server' }
];

let pollTimer = null;
let intentObserver = null;
let destroyMenu = null;
let activeViewId = 0;

function getEffectiveTheme(pref) {
  if (pref === 'light' || pref === 'dark') return pref;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(pref) {
  state.themePref = pref;
  localStorage.setItem('owrt_theme', pref);
  document.documentElement.dataset.theme = getEffectiveTheme(pref);
  document.documentElement.dataset.themePref = pref;
}

export function cycleTheme() {
  const order = ['light', 'dark', 'auto'];
  const next = order[(order.indexOf(state.themePref) + 1) % order.length];
  applyTheme(next);
  const labels = { auto: '自動', dark: '深色', light: '淺色' };
  showToast(`外觀：${labels[next]}`, 'info', 1800);
  updateThemeIcons();
}

function themeIconName() {
  if (state.themePref === 'light') return 'sun';
  if (state.themePref === 'dark') return 'moon';
  return 'auto';
}

function updateThemeIcons() {
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    btn.innerHTML = icon(themeIconName());
  });
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function setupIntentObservers(container) {
  if (intentObserver) intentObserver.disconnect();
  const scopes = container.querySelectorAll('.intent-scope');
  if (!scopes.length) return;

  const isTouch = window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches;
  if (isTouch && 'IntersectionObserver' in window) {
    intentObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          entry.target.classList.toggle('intent-visible', entry.isIntersecting);
        });
      },
      { threshold: 0.45, rootMargin: '-12% 0px -12% 0px' }
    );
    scopes.forEach((el) => intentObserver.observe(el));
  }

  scopes.forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a, input, select')) return;
      el.classList.toggle('intent-open');
    });
  });
}

function parseRoute() {
  const hash = window.location.hash.replace(/^#\/?/, '').trim();
  const found = TABS.find((t) => t.id === hash);
  return found ? found.id : 'overview';
}

function scrollToSection(sectionId) {
  if (!sectionId) return;
  requestAnimationFrame(() => {
    const target = document.getElementById(sectionId);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

function renderShell() {
  if (typeof destroyMenu === 'function') {
    destroyMenu();
    destroyMenu = null;
  }

  const app = document.getElementById('app');
  const hostname = escapeHtml(state.board?.hostname || 'OWRT');

  app.innerHTML = `
    <header class="top-nav-wrap">
      <div class="top-nav-inner intent-scope">
        <div class="nav-left">
          <a href="#/overview" class="brand-link">
            <span class="status-dot"></span>
            ${icon('router')}
            <span>${hostname}</span>
          </a>
          <button type="button" class="menu-trigger" id="desktop-menu-trigger" aria-expanded="false" aria-haspopup="true">
            ${icon('menu')}
            <span>選單</span>
          </button>
          <nav class="nav-tabs" aria-label="主導覽">
            ${TABS.map((t) => `
              <a href="#/${t.id}" class="nav-tab ${state.currentTab === t.id ? 'active' : ''}" data-tab="${t.id}">
                ${icon(t.icon)}
                <span>${t.label}</span>
              </a>
            `).join('')}
          </nav>
        </div>

        <div class="nav-right intent-actions">
          <button type="button" class="icon-btn" data-theme-toggle title="外觀">${icon(themeIconName())}</button>
          <button type="button" class="icon-btn" data-logout title="登出">${icon('logout')}</button>
        </div>
      </div>
    </header>

    <div id="desktop-menu-popover" class="menu-popover" aria-label="導覽子選單"></div>

    <header class="mobile-topbar">
      <a href="#/overview" class="brand-link">
        <span class="status-dot"></span>
        ${icon('router')}
        <span>${hostname}</span>
      </a>
      <div class="mobile-top-actions">
        <button type="button" class="icon-btn" data-theme-toggle aria-label="外觀">${icon(themeIconName())}</button>
        <button type="button" class="icon-btn" data-logout aria-label="登出">${icon('logout')}</button>
      </div>
    </header>

    <main id="view-root" class="workspace"></main>

    <div class="mobile-dock-wrap">
      <nav class="mobile-dock" aria-label="底部導覽">
        ${TABS.map((t) => `
          <a href="#/${t.id}" class="dock-btn ${state.currentTab === t.id ? 'active' : ''}" data-tab="${t.id}">
            ${icon(t.icon)}
            <span>${t.label}</span>
          </a>
        `).join('')}
      </nav>
    </div>
  `;

  app.querySelectorAll('[data-theme-toggle]').forEach((btn) => btn.addEventListener('click', cycleTheme));
  app.querySelectorAll('[data-logout]').forEach((btn) => btn.addEventListener('click', handleLogout));

  destroyMenu = initDesktopMenu(
    document.getElementById('desktop-menu-trigger'),
    document.getElementById('desktop-menu-popover'),
    {
      onSelect: async (item) => {
        if (!item.tab) return;
        state.pendingAction = item.action || null;
        if (item.tab !== state.currentTab) {
          window.location.hash = `#/${item.tab}`;
          if (item.section) {
            setTimeout(() => scrollToSection(item.section), 220);
          }
        } else {
          await navigateTo(item.tab);
          if (item.section) scrollToSection(item.section);
        }
      }
    }
  );
}

function updateNavActive() {
  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.classList.toggle('active', el.dataset.tab === state.currentTab);
  });
}

async function navigateTo(tab) {
  state.currentTab = tab;
  updateNavActive();
  stopPolling();

  const viewRoot = document.getElementById('view-root');
  if (!viewRoot) return;

  const viewToken = ++activeViewId;
  const ctx = {
    isCurrent: () => viewToken === activeViewId && state.currentTab === tab,
    bindIntents: () => setupIntentObservers(viewRoot),
    navigate: (target) => { window.location.hash = `#/${target}`; }
  };

  if (tab === 'overview') {
    await renderDashboard(viewRoot, ctx);
    if (ctx.isCurrent()) {
      pollTimer = setInterval(() => {
        if (!document.hidden && ctx.isCurrent()) {
          refreshDashboard(viewRoot, ctx);
        }
      }, 3000);
    }
  } else if (tab === 'devices') {
    await renderDevices(viewRoot, ctx);
  } else if (tab === 'network') {
    await renderNetwork(viewRoot, ctx);
  } else if (tab === 'services') {
    await renderServices(viewRoot, ctx);
  }
}

async function handleLogout() {
  stopPolling();
  await ubus.logout();
  resetSessionState();
  showToast('已登出', 'info');
  showLoginScreen();
}

function showLoginScreen() {
  stopPolling();
  if (typeof destroyMenu === 'function') {
    destroyMenu();
    destroyMenu = null;
  }
  const app = document.getElementById('app');
  renderLogin(app, {
    onSuccess: async () => {
      await enterConsole();
    },
    onThemeToggle: cycleTheme,
    themeIconName
  });
}

async function enterConsole() {
  try {
    state.board = await ubus.call('system', 'board');
  } catch {
    state.board = state.board || { hostname: 'OWRT' };
  }
  state.currentTab = parseRoute();
  renderShell();
  await navigateTo(state.currentTab);

  if (!sessionStorage.getItem('owrt_pwd_prompt_dismissed')) {
    const auth = await ubus.call('owrt.sys', 'auth_status').catch(() => ({ password_empty: false }));
    if (auth && auth.password_empty === true) {
      openPasswordSheet({
        firstSetup: true,
        onDismiss: () => sessionStorage.setItem('owrt_pwd_prompt_dismissed', '1')
      });
    }
  }
}

async function boot() {
  applyTheme(state.themePref);

  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (state.themePref === 'auto') applyTheme('auto');
    });
  }

  ubus.onUnauthorized = () => {
    resetSessionState();
    showToast('登入狀態已過期，請重新認證', 'error');
    showLoginScreen();
  };

  window.addEventListener('hashchange', () => {
    if (!document.getElementById('view-root')) return;
    const next = parseRoute();
    if (next !== state.currentTab) {
      navigateTo(next);
    }
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('/owrt-ui/sw.js').catch(() => {});
  }

  if (state.demo) {
    await enterConsole();
    return;
  }

  const valid = await ubus.validateSession();
  if (valid) {
    await enterConsole();
  } else {
    showLoginScreen();
  }
}

boot();
