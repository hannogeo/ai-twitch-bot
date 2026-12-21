'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage } = require('electron');

const { makeConfig } = require('./lib/config');
const {
  AuthError,
  startBrowserAuthFlow,
  exchangeCodeForToken,
  getUserInfo,
  ensureBotToken,
  getEffectiveSettings,
} = require('./lib/twitch-auth');
const { AIModule } = require('./lib/ai');
const { IRCBot } = require('./lib/irc');
const { getLocalVersion, checkForUpdate, downloadUpdate, applyUpdate, cleanupUpdateArtifacts } = require('./lib/updater');

const BASE_DIR = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '.');
const VERSION = getLocalVersion(BASE_DIR);

const config = makeConfig(BASE_DIR);
const bot = config.bot;
const ai = config.ai;
const ui = config.ui;
const aiModule = new AIModule(ai);

let win = null;
let tray = null;
let botState = { running: false, busy: false, irc: null, refreshTimer: null };
let activeAuth = null;
let isQuitting = false;
let shutdownStarted = false;
let allowQuit = false;

function _stopRefreshTimer() {
  if (botState.refreshTimer) {
    clearInterval(botState.refreshTimer);
    botState.refreshTimer = null;
  }
}

function _startRefreshTimer() {
  _stopRefreshTimer();
  botState.refreshTimer = setInterval(async () => {
    if (!botState.running) return;
    const res = await ensureBotToken(bot).catch(() => null);
    if (res && res.refreshed) sendConfig();
  }, 60 * 60 * 1000);
}

function send(channel, payload) {
  if (channel === 'bot:status') updateTray();
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

function log(line) {
  send('log:append', { text: String(line) });
}

function sendConfig() {
  send('config:changed', { bot: bot.data, ai: ai.data, ui: ui.data, version: VERSION });
}

// ── Bot control ──────────────────────────────────────────────────────────

async function _connectBot({ forceRefresh = false, retriedAuth = false } = {}) {
  const authRes = await ensureBotToken(bot, { forceRefresh });
  if (authRes.refreshed || authRes.reason === 'expired') {
    sendConfig();
  }
  if (!authRes.ok) {
    if (authRes.reason === 'expired') {
      log(`Auth Error: ${authRes.message}`);
    } else if (authRes.reason === 'network') {
      log(`Connection Error: ${authRes.message}`);
    }
    send('bot:error', { message: authRes.message });
    return { running: false, error: authRes.message };
  }

  const eff = getEffectiveSettings(bot);
  if (!eff.TOKEN || !eff.NICK || !eff.CHANNEL) {
    const msg = !eff.CHANNEL
      ? 'Missing Streamer Channel in Bot Config.'
      : 'Missing credentials. Set up Bot Config first.';
    send('bot:error', { message: msg });
    return { running: false, error: msg };
  }

  botState.running = true;
  _startRefreshTimer();
  send('bot:status', { running: true });

  const merged = { ...bot.data, ...eff, MAX_CHARS: Math.max(25, Math.min(500, Number(ai.get('max_chars')) || 500)) };
  const irc = new IRCBot(merged, aiModule, log);
  botState.irc = irc;

  irc.run().then(async (res) => {
    if (botState.irc !== irc) return;
    if (!botState.running || irc.stopped) {
      _stopRefreshTimer();
      botState.running = false;
      botState.irc = null;
      send('bot:status', { running: false });
      return;
    }

    if (res && res.authFailed && !retriedAuth) {
      log('Refreshing Twitch token and reconnecting...');
      const next = await _connectBot({ forceRefresh: true, retriedAuth: true });
      if (!next.running) {
        _stopRefreshTimer();
        botState.running = false;
        botState.irc = null;
        send('bot:status', { running: false });
      }
      return;
    }

    if (res && res.reconnect) {
      const next = await _connectBot({ forceRefresh: false, retriedAuth: false });
      if (!next.running) {
        _stopRefreshTimer();
        botState.running = false;
        botState.irc = null;
        send('bot:status', { running: false });
      }
      return;
    }

    _stopRefreshTimer();
    botState.running = false;
    botState.irc = null;
    send('bot:status', { running: false });
  });

  return { running: true };
}

async function toggleBot() {
  if (botState.busy) {
    return { running: botState.running, busy: true };
  }
  botState.busy = true;
  try {
    if (botState.running) {
      _stopRefreshTimer();
      if (botState.irc) await botState.irc.stop();
      botState.running = false;
      botState.irc = null;
      send('bot:status', { running: false });
      return { running: false };
    }

    return await _connectBot();
  } finally {
    botState.busy = false;
  }
}

// ── Auth ─────────────────────────────────────────────────────────────────

function startSignIn(accountKey) {
  if (activeAuth) {
    activeAuth.cancelled = true;
    if (activeAuth.cancel) activeAuth.cancel();
  }
  const session = { cancelled: false, cancel: null };
  activeAuth = session;

  (async () => {
    try {
      const flow = startBrowserAuthFlow((url) => {
        send('auth:event', { type: 'browser', authorize_url: url });
        shell.openExternal(url);
      });
      session.cancel = flow.cancel;
      const code = await flow.promise;
      if (session.cancelled) return;
      const tokens = await exchangeCodeForToken(code);
      if (session.cancelled) return;
      let info = null;
      try {
        info = await getUserInfo(tokens.access_token);
      } catch (_e) {
        info = null;
      }
      if (!info) {
        throw new AuthError('Could not fetch account info.');
      }
      const auth = { ...(bot.get('TWITCH_AUTH') || {}) };
      auth[accountKey] = {
        login: info.login,
        display_name: info.display_name,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
      };
      bot.set('TWITCH_AUTH', auth);
      bot.save();
      if (activeAuth === session) activeAuth = null;
      send('auth:event', { type: 'done', account: accountKey, info });
      sendConfig();
    } catch (e) {
      if (!session.cancelled) {
        send('auth:event', { type: 'error', error: e.message || 'Sign-in failed.' });
      }
      if (activeAuth === session) activeAuth = null;
    }
  })();
}

function signOut(accountKey) {
  const auth = { ...(bot.get('TWITCH_AUTH') || {}) };
  delete auth[accountKey];
  bot.set('TWITCH_AUTH', auth);
  bot.save();
  sendConfig();
  return { ok: true };
}

// ── Update ───────────────────────────────────────────────────────────────

async function checkUpdate(opts = {}) {
  cleanupUpdateArtifacts(BASE_DIR);
  const update = await checkForUpdate(BASE_DIR);
  if (update) {
    send('update:event', { type: 'available', version: update.version, url: update.url });
  } else {
    send('update:event', { type: 'none', manual: !!opts.manual });
  }
  return update;
}

async function startUpdate(url) {
  if (!app.isPackaged) {
    send('update:event', { type: 'error', error: 'Updates only work in packaged builds.' });
    return;
  }
  try {
    const zipPath = await downloadUpdate(url, BASE_DIR, (percent, kbps, remaining) => {
      send('update:event', { type: 'progress', percent, kbps, remaining });
    });
    send('update:event', { type: 'installing' });
    const exeName = path.basename(process.execPath);
    await applyUpdate(zipPath, BASE_DIR, exeName);
    setTimeout(() => app.quit(), 500);
  } catch (e) {
    send('update:event', { type: 'error', error: e.message || 'Update failed.' });
  }
}

// ── Window / tray ────────────────────────────────────────────────────────

function trayIconPath() {
  const ico = path.join(BASE_DIR, 'assets', 'app-icon.ico');
  const png = path.join(BASE_DIR, 'assets', 'app-icon.png');
  const img = nativeImage.createFromPath(ico);
  return img.isEmpty() ? png : ico;
}

function showWindow() {
  if (isQuitting) return;
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

function hideToTray() {
  if (!win || win.isDestroyed()) return;
  win.hide();
  if (!ui.get('tray_hint_shown')) {
    ui.set('tray_hint_shown', true);
    ui.save();
    try {
      if (process.platform === 'win32' && tray) {
        tray.displayBalloon({
          icon: nativeImage.createFromPath(trayIconPath()),
          title: 'AI Twitch Bot',
          content: 'Still running in the system tray. Right-click the tray icon to quit.',
        });
      }
    } catch (_e) {
      // Balloons are best-effort.
    }
  }
}

function updateTray() {
  if (!tray) return;
  const running = botState.running;
  tray.setToolTip(`AI Twitch Bot — ${running ? 'Running' : 'Stopped'}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open AI Twitch Bot', click: () => showWindow() },
    {
      label: running ? 'Stop bot' : 'Start bot',
      enabled: !botState.busy,
      click: () => {
        toggleBot().finally(() => updateTray());
      },
    },
    {
      label: 'Check for updates…',
      click: () => {
        showWindow();
        checkUpdate({ manual: true });
      },
    },
    { type: 'separator' },
    { label: 'Quit', click: () => quitApp() },
  ]));
}

function createTray() {
  if (tray) return;
  tray = new Tray(trayIconPath());
  tray.on('click', () => showWindow());
  tray.on('double-click', () => showWindow());
  updateTray();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1020,
    height: 740,
    minWidth: 760,
    minHeight: 560,
    title: 'AI Twitch Bot',
    backgroundColor: '#0e1015',
    icon: trayIconPath(),
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0c0e12',
      symbolColor: '#aab2c2',
      height: 40,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => {
    if (!isQuitting && ui.get('close_to_tray')) {
      e.preventDefault();
      hideToTray();
    }
  });
  win.on('closed', () => {
    win = null;
  });
}

async function stopBotForQuit() {
  _stopRefreshTimer();
  if (activeAuth) {
    activeAuth.cancelled = true;
    if (activeAuth.cancel) activeAuth.cancel();
    activeAuth = null;
  }
  if (botState.irc) {
    const irc = botState.irc;
    botState.irc = null;
    try {
      await irc.stop();
    } catch (_e) {
      // Best-effort shutdown.
    }
  }
  botState.running = false;
}

function beginShutdown() {
  if (shutdownStarted) return;
  shutdownStarted = true;
  isQuitting = true;
  stopBotForQuit().finally(() => {
    allowQuit = true;
    app.quit();
  });
}

function quitApp() {
  beginShutdown();
}

// ── IPC ──────────────────────────────────────────────────────────────────

ipcMain.handle('config:get', () => ({ bot: bot.data, ai: ai.data, ui: ui.data, version: VERSION }));

ipcMain.handle('config:save-bot', (_e, patch) => {
  if (patch && typeof patch === 'object') {
    for (const key of ['CONNECT_MSG_ENABLED', 'DISCONNECT_MSG_ENABLED', 'TRIGGER_TAG', 'TRIGGER_CMD', 'TRIGGER_REP', 'TRIGGER_OTHER_REP', 'COMMANDS', 'STREAMER_USER']) {
      if (key in patch) bot.set(key, patch[key]);
    }
    bot.save();
  }
  return { ok: true };
});

ipcMain.handle('config:save-ai', (_e, patch) => {
  if (patch && typeof patch === 'object') {
    if ('api_key' in patch) ai.set('api_key', patch.api_key);
    if ('system_instruction' in patch) ai.set('system_instruction', patch.system_instruction);
    if ('max_chars' in patch) {
      const n = Number(patch.max_chars);
      ai.set('max_chars', Number.isFinite(n) ? Math.max(25, Math.min(500, Math.round(n))) : 500);
    }
    ai.save();
    aiModule._initClient();
  }
  return { ok: true };
});

ipcMain.handle('config:set-chatter-context', (_e, patch) => {
  if (patch && typeof patch === 'object') {
    ai.set('chatter_context', patch);
    ai.save();
  }
  return { ok: true };
});

ipcMain.handle('config:save-ui', (_e, patch) => {
  if (patch && typeof patch === 'object' && 'close_to_tray' in patch) {
    ui.set('close_to_tray', !!patch.close_to_tray);
    ui.save();
  }
  return { ok: true };
});

ipcMain.handle('auth:sign-in', (_e, accountKey) => {
  startSignIn(accountKey);
  return { ok: true };
});

ipcMain.handle('auth:sign-out', (_e, accountKey) => signOut(accountKey));

ipcMain.handle('auth:cancel', () => {
  if (activeAuth) {
    activeAuth.cancelled = true;
    if (activeAuth.cancel) activeAuth.cancel();
  }
  return { ok: true };
});

ipcMain.handle('bot:toggle', () => toggleBot());

ipcMain.handle('update:check', (_e, opts) => checkUpdate(opts || {}));

ipcMain.handle('update:start', (_e, url) => startUpdate(url));

ipcMain.handle('app:open-external', (_e, url) => {
  const { shell } = require('electron');
  shell.openExternal(url);
  return { ok: true };
});

ipcMain.handle('app:copy-text', (_e, text) => {
  const { clipboard } = require('electron');
  clipboard.writeText(String(text || ''));
  return { ok: true };
});

// ── Lifecycle ────────────────────────────────────────────────────────────

function onReady() {
  createTray();
  createWindow();

  app.on('activate', () => {
    showWindow();
  });

  setTimeout(() => checkUpdate(), 3000);

  if (process.env.AITWITCHBOT_NO_AUTOSTART === '1') {
    setTimeout(() => log('Auto-start skipped. Press Start bot when you want to connect.'), 1500);
    return;
  }

  const auth = bot.get('TWITCH_AUTH') || {};
  if (auth.bot && auth.bot.expired) {
    setTimeout(() => {
      log('Auth Error: Twitch session expired. Please sign in again in Bot Config.');
    }, 1500);
  } else {
    const eff = getEffectiveSettings(bot);
    if (eff.TOKEN) {
      setTimeout(() => {
        toggleBot();
      }, 1500);
    }
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(onReady);

  // Route every quit (tray, window close, updater) through a clean shutdown.
  app.on('before-quit', (e) => {
    if (allowQuit) return;
    e.preventDefault();
    beginShutdown();
  });

  app.on('window-all-closed', () => {
    if (!allowQuit) quitApp();
  });

  app.on('will-quit', () => {
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });
}
