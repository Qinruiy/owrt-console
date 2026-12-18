import { ubus } from '../ubus.js';
import { icon } from '../icons.js';
import { escapeHtml, showToast } from '../utils.js';

export function renderLogin(container, { onSuccess, onThemeToggle, themeIconName }) {
  container.innerHTML = `
    <div class="login-page">
      <div class="login-panel intent-scope">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <h1 class="page-title">${icon('router')}<span>OWRT</span></h1>
          <div class="intent-actions">
            <button type="button" class="icon-btn" data-theme-toggle aria-label="外觀">${icon(themeIconName())}</button>
          </div>
        </div>

        <form id="login-form" class="form-stack" autocomplete="on">
          <div>
            <label class="field-label" for="login-user">帳號</label>
            <input id="login-user" class="input-field" name="username" type="text" value="${escapeHtml(ubus.username || 'root')}" required autocomplete="username" />
          </div>

          <div>
            <label class="field-label" for="login-pass">密碼</label>
            <div class="input-wrap">
              <input id="login-pass" class="input-field" name="password" type="password" autocomplete="current-password" style="padding-right:44px;" />
              <button type="button" class="icon-btn toggle-vis" id="toggle-pass-vis" aria-label="顯示密碼">${icon('eye')}</button>
            </div>
          </div>

          <label style="display:flex;align-items:center;justify-content:space-between;font-size:14px;color:var(--text-secondary);cursor:pointer;">
            <span>保持登入</span>
            <button type="button" role="switch" id="remember-switch" class="ios-switch" aria-checked="true">
              <span class="thumb"></span>
            </button>
          </label>

          <div id="login-err" class="form-error" hidden></div>

          <button type="submit" id="login-submit" class="btn-primary btn-block"><span>登入</span>${icon('arrowUpRight')}</button>
        </form>

        <div class="login-footer intent-actions" style="justify-content:flex-end;">
          <a href="?demo=1" style="display:inline-flex;align-items:center;gap:4px;color:var(--accent);font-weight:500;">${icon('eye')}<span>預覽模式</span></a>
        </div>
      </div>
    </div>
  `;

  const themeBtn = container.querySelector('[data-theme-toggle]');
  themeBtn.addEventListener('click', () => {
    onThemeToggle();
    themeBtn.innerHTML = icon(themeIconName());
  });

  const passInput = container.querySelector('#login-pass');
  const visBtn = container.querySelector('#toggle-pass-vis');
  visBtn.addEventListener('click', () => {
    const show = passInput.type === 'password';
    passInput.type = show ? 'text' : 'password';
    visBtn.innerHTML = icon(show ? 'eyeOff' : 'eye');
  });

  const rememberBtn = container.querySelector('#remember-switch');
  let remember = true;
  rememberBtn.addEventListener('click', () => {
    remember = !remember;
    rememberBtn.setAttribute('aria-checked', remember ? 'true' : 'false');
  });

  const form = container.querySelector('#login-form');
  const errBox = container.querySelector('#login-err');
  const submitBtn = container.querySelector('#login-submit');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    const username = container.querySelector('#login-user').value.trim() || 'root';
    const password = passInput.value;

    submitBtn.disabled = true;
    submitBtn.textContent = '驗證中…';
    try {
      await ubus.login(username, password, remember);
      showToast('已連線', 'success');
      await onSuccess();
    } catch (err) {
      errBox.textContent = err.message || '帳號或密碼錯誤';
      errBox.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = '登入';
    }
  });
}
