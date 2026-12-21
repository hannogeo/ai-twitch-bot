'use strict';

const bridge = window.api;
const $ = (sel) => document.querySelector(sel);

const state = {
  config: null,
  version: '',
  running: false,
  update: null,
  authOpen: false,
};

let toastTimer = null;

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2200);
}

function openExternal(url) {
  bridge.openExternal(url);
}

async function copyText(text) {
  await bridge.copyText(text);
  toast('Copied to clipboard');
}

// ── Log ────────────────────────────────────────────────────

const USER_COLORS = ['#cda927', '#A970FF', '#da639b', '#3BCB84', '#56b6c2', '#61afef', '#e5c07b'];

function userColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return USER_COLORS[h % USER_COLORS.length];
}

function appendLog(payload) {
  const text = payload.text || '';
  const log = $('#log');
  const line = document.createElement('div');
  line.className = 'log-line';

  if (text.startsWith('BOT -> ')) {
    const rest = text.slice(7);
    const idx = rest.indexOf(': ');
    const who = idx >= 0 ? rest.slice(0, idx) : '';
    const msg = idx >= 0 ? rest.slice(idx + 2) : rest;
    line.classList.add('bot');
    const user = document.createElement('span');
    user.className = 'log-user';
    user.textContent = 'AI Twitch Bot';
    const tag = document.createElement('span');
    tag.className = 'bot-tag';
    tag.textContent = 'BOT';
    const p = document.createElement('span');
    p.className = 'log-msg';
    p.textContent = msg;
    line.append(user, tag, p);
    if (text.includes('FAILED')) line.classList.add('err');
  } else if (/^[^:]+: /.test(text)) {
    const idx = text.indexOf(': ');
    const who = text.slice(0, idx);
    const msg = text.slice(idx + 2);
    line.classList.add('chat');
    const user = document.createElement('span');
    user.className = 'log-user';
    user.style.color = userColor(who);
    user.textContent = who;
    const p = document.createElement('span');
    p.className = 'log-msg';
    p.textContent = msg;
    line.append(user, p);
  } else {
    const isError = text.includes('Error') || text.includes('FAILED');
    line.classList.add(isError ? 'sys-err' : 'sys');
    line.textContent = text;
  }

  log.appendChild(line);
  while (log.children.length > 500) log.removeChild(log.firstChild);
  log.scrollTop = log.scrollHeight;
}

// ── Status / toggle ────────────────────────────────────────

function renderStatus() {
  const badge = $('#status-badge');
  const btn = $('#btn-toggle');
  badge.classList.toggle('running', state.running);
  badge.querySelector('.label').textContent = state.running ? 'Running' : 'Stopped';
  const overview = $('#overview-status-text');
  if (overview) overview.textContent = state.running ? 'Bot is live' : 'Bot is stopped';
  btn.classList.toggle('btn-stop', state.running);
  btn.classList.toggle('btn-start', !state.running);
  btn.textContent = state.running ? 'Stop bot' : 'Start bot';
}

async function toggleBot() {
  await bridge.toggleBot();
}

// ── Auth ───────────────────────────────────────────────────

function accountEl(container, key, title, subtitle) {
  const card = document.createElement('div');
  card.className = 'account-card';

  const head = document.createElement('div');
  head.className = 'account-head';
  const name = document.createElement('span');
  name.className = 'account-name';
  name.textContent = title;
  const status = document.createElement('span');
  status.className = 'account-status';
  head.append(name, status);

  const sub = document.createElement('div');
  sub.className = 'account-sub';
  sub.textContent = subtitle;

  const actions = document.createElement('div');
  actions.className = 'account-actions';

  const signInBtn = document.createElement('button');
  signInBtn.className = 'btn btn-accent';
  signInBtn.textContent = 'Sign in with Twitch';
  signInBtn.addEventListener('click', () => bridge.signIn(key));

  const signOutBtn = document.createElement('button');
  signOutBtn.className = 'btn btn-outline';
  signOutBtn.textContent = 'Sign out';
  signOutBtn.style.display = 'none';
  signOutBtn.addEventListener('click', async () => {
    await bridge.signOut(key);
    toast('Signed out');
  });

  actions.append(signInBtn, signOutBtn);
  card.append(head, sub, actions);

  container.replaceChildren(card);

  return { status, signInBtn, signOutBtn };
}

function renderAuth() {
  const botCfg = state.config.bot;
  const auth = botCfg.TWITCH_AUTH || {};
  const botAccount = auth.bot || {};

  const b = accountEl(
    $('#account-bot'),
    'bot',
    'Bot Account',
    'The account that reads and writes chat messages.'
  );

  const name = botAccount.display_name || botAccount.login || '';
  const expired = !!botAccount.expired || (!!name && !botAccount.access_token);
  if (name && !expired) {
    b.status.textContent = `Signed in as @${name}`;
    b.status.classList.add('signed-in');
    b.status.classList.remove('expired');
    b.signInBtn.style.display = 'none';
    b.signOutBtn.style.display = '';
  } else if (name && expired) {
    b.status.textContent = `Session expired (@${name})`;
    b.status.classList.remove('signed-in');
    b.status.classList.add('expired');
    b.signInBtn.textContent = 'Sign in again';
    b.signInBtn.style.display = '';
    b.signOutBtn.style.display = '';
  } else {
    b.status.textContent = 'Not signed in';
    b.status.classList.remove('signed-in', 'expired');
    b.signInBtn.style.display = '';
    b.signOutBtn.style.display = 'none';
  }
}

function showAuthBrowser(evt) {
  state.authOpen = true;
  const modal = $('#auth-modal');
  const body = $('#auth-body');
  const cancelBtn = $('#auth-cancel');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.onclick = () => {
    bridge.cancelSignIn();
    closeAuth();
  };
  const uri = evt.authorize_url || '';
  body.innerHTML = `
    <div class="steps">
      <div>Approve the app in your browser to sign in with your bot account.</div>
      <div style="height:8px"></div>
      <div class="code-row">
        <button class="btn btn-accent" id="auth-open">Open Twitch</button>
        <button class="btn btn-ghost btn-small" id="auth-copy-url">Copy link</button>
      </div>
      <div class="note" style="margin-top:8px">Tip: Use Copy link if your bot account is signed in on a different browser profile.</div>
      <div style="height:8px"></div>
      <div class="muted">Waiting for authorization...</div>
    </div>`;
  $('#auth-open').addEventListener('click', () => openExternal(uri));
  $('#auth-copy-url').addEventListener('click', () => copyText(uri));
  modal.hidden = false;
}

function closeAuth() {
  state.authOpen = false;
  $('#auth-modal').hidden = true;
}

function showAuthError(message) {
  const body = $('#auth-body');
  body.innerHTML = `
    <div style="color:var(--red);font-size:26px">&#9888;</div>
    <div class="muted">${escapeHtml(message)}</div>`;
  const cancelBtn = $('#auth-cancel');
  cancelBtn.textContent = 'Close';
  cancelBtn.onclick = () => closeAuth();
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function confirmDialog(message) {
  return new Promise((resolve) => {
    const modal = document.createElement('div');
    modal.className = 'modal confirm-modal';
    modal.innerHTML = `
      <div class="modal-card">
        <div class="modal-title">Please confirm</div>
        <div class="modal-body">${escapeHtml(message)}</div>
        <div class="modal-actions">
          <button class="btn btn-ghost" data-choice="cancel">Cancel</button>
          <button class="btn btn-accent" data-choice="ok">Confirm</button>
        </div>
      </div>`;
    const finish = (result) => {
      document.removeEventListener('keydown', onKey);
      modal.remove();
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') finish(false);
    };
    modal.querySelector('[data-choice="cancel"]').addEventListener('click', () => finish(false));
    modal.querySelector('[data-choice="ok"]').addEventListener('click', () => finish(true));
    document.addEventListener('keydown', onKey);
    document.body.appendChild(modal);
  });
}

// ── Bot Config ─────────────────────────────────────────────

function renderBotConfig() {
  const cfg = state.config.bot;
  $('#sw-conn').checked = !!cfg.CONNECT_MSG_ENABLED;
  $('#sw-disc').checked = !!cfg.DISCONNECT_MSG_ENABLED;
  $('#sw-tag').checked = !!cfg.TRIGGER_TAG;
  $('#sw-cmd').checked = !!cfg.TRIGGER_CMD;
  $('#sw-rep').checked = !!cfg.TRIGGER_REP;
  $('#sw-other-rep').checked = !!cfg.TRIGGER_OTHER_REP;
  $('#in-cmds').value = cfg.COMMANDS || '!ai, !aichat';
  $('#in-streamer-user').value = cfg.STREAMER_USER || '';
  const effNick = nickLabel();
  $('#sw-tag-label').textContent = `Activate on @${effNick || 'Bot'} tag`;
  renderAuth();
  renderOverviewMeta();
}

function renderOverviewMeta() {
  const cfg = state.config.bot || {};
  const auth = cfg.TWITCH_AUTH || {};
  const botAccount = auth.bot || {};
  const channel = (cfg.STREAMER_USER || '').replace(/^#/, '').trim();
  const account = botAccount.display_name || botAccount.login || '';
  $('#overview-channel').textContent = channel ? `#${channel}` : 'Not set';
  $('#overview-account').textContent = account ? `@${account}` : 'Not signed in';
}

function renderUiConfig() {
  const uiCfg = (state.config && state.config.ui) || {};
  $('#sw-tray').checked = uiCfg.close_to_tray !== false;
}

function renderVersion(version) {
  state.version = version || '';
  const text = `v${state.version}`;
  $('#about-version').textContent = text;
  const titleVer = $('#titlebar-version');
  if (titleVer) titleVer.textContent = text;
}

function nickLabel() {
  const auth = (state.config.bot.TWITCH_AUTH || {});
  return (auth.bot && auth.bot.login || '').replace(/^#/, '');
}

async function saveBot() {
  await bridge.saveBotConfig({
    CONNECT_MSG_ENABLED: $('#sw-conn').checked,
    DISCONNECT_MSG_ENABLED: $('#sw-disc').checked,
    TRIGGER_TAG: $('#sw-tag').checked,
    TRIGGER_CMD: $('#sw-cmd').checked,
    TRIGGER_REP: $('#sw-rep').checked,
    TRIGGER_OTHER_REP: $('#sw-other-rep').checked,
    COMMANDS: $('#in-cmds').value.trim(),
    STREAMER_USER: $('#in-streamer-user').value.replace(/^#/, '').trim().toLowerCase(),
  });
  toast('Bot settings saved');
}

// ── AI Config ──────────────────────────────────────────────

function renderAiConfig() {
  const cfg = state.config.ai;
  $('#in-key').value = cfg.api_key || '';
  $('#in-instr').value = cfg.system_instruction || '';
  const mc = clampMaxChars(cfg.max_chars);
  $('#in-maxchars').value = mc;
  $('#in-maxchars-num').value = mc;
  renderContexts();
}

function renderContexts() {
  const list = $('#ctx-list');
  list.replaceChildren();
  const ctx = state.config.ai.chatter_context || {};
  for (const username of Object.keys(ctx).sort()) {
    const info = ctx[username];

    const item = document.createElement('div');
    item.className = 'ctx-item';

    const user = document.createElement('div');
    user.className = 'ctx-user';
    user.textContent = `@${username}`;

    const body = document.createElement('div');
    body.className = 'ctx-body';
    const ta = document.createElement('textarea');
    ta.value = info;
    ta.rows = 2;
    body.appendChild(ta);

    const actions = document.createElement('div');
    actions.className = 'ctx-actions';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'btn btn-ghost btn-small';
    saveBtn.textContent = 'Save';
    saveBtn.addEventListener('click', async () => {
      const next = { ...(state.config.ai.chatter_context || {}) };
      next[username] = ta.value.trim();
      await bridge.setChatterContext(next);
      state.config.ai.chatter_context = next;
      toast('Context saved');
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-ghost btn-small';
    delBtn.textContent = 'Remove';
    delBtn.addEventListener('click', async () => {
      if (!(await confirmDialog(`Remove context for @${username}?`))) return;
      const next = { ...(state.config.ai.chatter_context || {}) };
      delete next[username];
      await bridge.setChatterContext(next);
      state.config.ai.chatter_context = next;
      renderContexts();
    });

    actions.append(saveBtn, delBtn);
    item.append(user, body, actions);
    list.appendChild(item);
  }
}

function clampMaxChars(n) {
  const v = Math.round(Number(n) || 500);
  return Math.max(25, Math.min(500, v));
}

async function saveAi() {
  const maxChars = clampMaxChars($('#in-maxchars-num').value);
  await bridge.saveAiConfig({
    api_key: $('#in-key').value.trim(),
    system_instruction: $('#in-instr').value.trim(),
    max_chars: maxChars,
  });
  state.config.ai.api_key = $('#in-key').value.trim();
  state.config.ai.system_instruction = $('#in-instr').value.trim();
  state.config.ai.max_chars = maxChars;
  toast('AI settings saved');
}

// ── Update banner ──────────────────────────────────────────

function renderUpdate() {
  const banner = $('#update-banner');
  const detail = $('#update-detail');
  const actions = $('#update-actions');
  const u = state.update;

  if (!u) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;

  if (u.type === 'available') {
    detail.textContent = `Version ${u.version} is available.`;
    actions.innerHTML = '';
    const btn = document.createElement('button');
    btn.className = 'btn btn-accent';
    btn.textContent = 'Download & Install';
    btn.addEventListener('click', () => bridge.startUpdate(u.url));
    actions.appendChild(btn);
  } else if (u.type === 'progress') {
    detail.textContent = `Downloading... ${Math.round(u.percent * 100)}%`;
    actions.innerHTML = `
      <div class="progress-bar"><div class="progress-fill" style="width:${Math.round(u.percent * 100)}%"></div></div>`;
  } else if (u.type === 'installing') {
    detail.textContent = 'Installing...';
    actions.innerHTML = '';
  } else if (u.type === 'error') {
    detail.textContent = `Update failed: ${u.error}`;
    actions.innerHTML = '';
  }
}

// ── Views ──────────────────────────────────────────────────

function switchView(name) {
  state.view = name;
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('active', tab.dataset.view === name);
  }
  for (const view of document.querySelectorAll('.view')) {
    view.classList.toggle('active', view.id === `view-${name}`);
  }
}

// ── Init ───────────────────────────────────────────────────

function wireEvents() {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  }

  $('#btn-toggle').addEventListener('click', toggleBot);
  $('#save-bot').addEventListener('click', saveBot);
  $('#save-ai').addEventListener('click', saveAi);

  $('#toggle-key').addEventListener('click', () => {
    const input = $('#in-key');
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    $('#toggle-key').classList.toggle('visible', hidden);
    $('#toggle-key').setAttribute('aria-label', hidden ? 'Hide Groq API key' : 'Show Groq API key');
  });

  $('#in-maxchars').addEventListener('input', () => {
    $('#in-maxchars-num').value = $('#in-maxchars').value;
  });
  $('#in-maxchars-num').addEventListener('input', () => {
    $('#in-maxchars').value = clampMaxChars($('#in-maxchars-num').value);
  });

  $('#sw-tray').addEventListener('change', async () => {
    const enabled = $('#sw-tray').checked;
    await bridge.saveUiConfig({ close_to_tray: enabled });
    if (state.config) {
      state.config.ui = { ...(state.config.ui || {}), close_to_tray: enabled };
    }
    toast(enabled ? 'Closing the window keeps the app in the tray' : 'Closing the window quits the app');
  });

  $('#check-update').addEventListener('click', () => {
    bridge.checkUpdate({ manual: true });
  });

  $('#ctx-add').addEventListener('click', async () => {
    const user = $('#ctx-user').value.trim().toLowerCase();
    const info = $('#ctx-info').value.trim();
    if (!user || !info) return;
    const next = { ...(state.config.ai.chatter_context || {}), [user]: info };
    await bridge.setChatterContext(next);
    state.config.ai.chatter_context = next;
    $('#ctx-user').value = '';
    $('#ctx-info').value = '';
    renderContexts();
  });

  $('#log-clear').addEventListener('click', async () => {
    if (!(await confirmDialog('Clear the bot log?'))) return;
    $('#log').replaceChildren();
  });

  $('#update-close').addEventListener('click', () => {
    state.update = null;
    renderUpdate();
  });

  $('#about-repo').addEventListener('click', (e) => {
    e.preventDefault();
    openExternal('https://github.com/hannogeo/ai-twitch-bot');
  });

  bridge.onConfigChanged((payload) => {
    state.config = payload;
    renderVersion(payload.version);
    renderBotConfig();
    renderAiConfig();
    renderUiConfig();
  });

  bridge.onAuthEvent((evt) => {
    if (evt.type === 'browser') showAuthBrowser(evt);
    else if (evt.type === 'done') {
      closeAuth();
      toast(`Signed in as @${evt.info.login}`);
    } else if (evt.type === 'error') {
      if (state.authOpen) showAuthError(evt.error);
      else toast(evt.error);
    }
  });

  bridge.onBotStatus((s) => {
    state.running = s.running;
    renderStatus();
  });

  bridge.onBotError((e) => {
    toast(e.message);
  });

  bridge.onLog(appendLog);

  bridge.onUpdate((u) => {
    if (u.type === 'none') {
      if (u.manual) toast('You are up to date');
      return;
    }
    state.update = u;
    renderUpdate();
  });
}

async function init() {
  wireEvents();
  const config = await bridge.getConfig();
  state.config = config;
  renderVersion(config.version);
  renderStatus();
  renderBotConfig();
  renderAiConfig();
  renderUiConfig();
  bridge.checkUpdate();
}

document.addEventListener('DOMContentLoaded', init);
