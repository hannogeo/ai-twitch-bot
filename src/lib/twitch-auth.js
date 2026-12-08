'use strict';

const crypto = require('crypto');
const http = require('http');

const TWITCH_CLIENT_ID = 'y47e05f85dhmsw4tdsq2loiunwsdci';
const AUTH_PROXY_URL = 'https://ai-twitch-bot.vercel.app';
const REDIRECT_PORT = 39124;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/callback`;
const SCOPES = 'chat:read chat:edit';

const AUTHORIZE_URL = 'https://id.twitch.tv/oauth2/authorize';
const VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';
const USERS_URL = 'https://api.twitch.tv/helix/users';

const AUTH_TIMEOUT_MS = 5 * 60 * 1000;
const MIN_VALID_SECONDS = 1800; // Refresh proactively when under 30 min remaining
let _ensureInFlight = null;

class AuthError extends Error {}

function _proxyBase() {
  return String(AUTH_PROXY_URL || '').replace(/\/+$/, '');
}

function _assertConfigured() {
  if (!TWITCH_CLIENT_ID || TWITCH_CLIENT_ID.startsWith('REPLACE_')) {
    throw new AuthError('TWITCH_CLIENT_ID is not configured in src/lib/twitch-auth.js.');
  }
  const base = _proxyBase();
  if (!base || base.includes('REPLACE_')) {
    throw new AuthError('AUTH_PROXY_URL is not configured in src/lib/twitch-auth.js.');
  }
}

function _isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function _callbackPage(title, detail, ok) {
  const accent = ok ? '#3BCB84' : '#F16A70';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #121214; color: #f1eff5; display: grid; place-items: center; min-height: 100vh; }
  .card { background: #1c1b22; border: 1px solid #2b2932; border-radius: 14px; padding: 28px 32px; max-width: 420px; text-align: center; }
  h1 { margin: 0 0 10px; font-size: 20px; color: ${accent}; }
  p { margin: 0; color: #a6a1b0; font-size: 14px; line-height: 1.5; }
</style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${detail}</p>
  </div>
</body>
</html>`;
}

function startBrowserAuthFlow(onAuthorizeUrl) {
  _assertConfigured();

  const state = crypto.randomBytes(16).toString('hex');
  const params = new URLSearchParams({
    client_id: TWITCH_CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES,
    state,
  });
  const authorizeUrl = `${AUTHORIZE_URL}?${params.toString()}`;

  let server = null;
  let timer = null;
  let settled = false;
  let rejectPromise = null;

  function cleanup() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (server) {
      const s = server;
      server = null;
      try {
        if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
        s.close();
      } catch (_e) {}
    }
  }

  const promise = new Promise((resolve, reject) => {
    rejectPromise = reject;

    function finishErr(err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    }

    function finishOk(code) {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(code);
    }

    server = http.createServer((req, res) => {
      if (!_isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const url = new URL(req.url || '/', REDIRECT_URI);
      if (url.pathname !== '/callback') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const reqState = url.searchParams.get('state') || '';
      if (reqState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(_callbackPage('Sign-in failed', 'State mismatch. Please close this tab and try again.', false));
        finishErr(new AuthError('Sign-in state mismatch. Please try again.'));
        return;
      }

      const errParam = url.searchParams.get('error');
      if (errParam) {
        const desc = url.searchParams.get('error_description') || 'Sign-in was denied or cancelled on Twitch.';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(_callbackPage('Sign-in cancelled', 'You can close this tab and return to AI Twitch Bot.', false));
        finishErr(new AuthError(errParam === 'access_denied' ? 'Sign-in was denied or cancelled on Twitch.' : desc));
        return;
      }

      const code = url.searchParams.get('code') || '';
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(_callbackPage('Sign-in failed', 'No authorization code received. Please try again.', false));
        finishErr(new AuthError('No authorization code received from Twitch.'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(_callbackPage('Signed in!', 'You can close this tab and return to AI Twitch Bot.', true));
      finishOk(code);
    });

    server.on('error', (err) => {
      const msg = err.code === 'EADDRINUSE'
        ? `Port ${REDIRECT_PORT} is already in use. Close any other sign-in window and try again.`
        : `Could not start sign-in listener: ${err.message}`;
      finishErr(new AuthError(msg));
    });

    server.listen(REDIRECT_PORT, () => {
      timer = setTimeout(() => {
        finishErr(new AuthError('Sign-in timed out. Please try again.'));
      }, AUTH_TIMEOUT_MS);
      if (onAuthorizeUrl) onAuthorizeUrl(authorizeUrl);
    });
  });

  return {
    promise,
    cancel() {
      if (settled) return;
      settled = true;
      cleanup();
      if (rejectPromise) rejectPromise(new AuthError('Sign-in cancelled.'));
    },
  };
}

async function exchangeCodeForToken(code) {
  _assertConfigured();
  let resp;
  try {
    resp = await fetch(`${_proxyBase()}/api/twitch/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, redirect_uri: REDIRECT_URI }),
    });
  } catch (e) {
    throw new AuthError(`Network error: ${e.message}`);
  }
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 200 && data.access_token) {
    return data;
  }
  throw new AuthError(`Sign-in failed: ${data.message || `HTTP ${resp.status}`}`);
}

async function validateToken(accessToken) {
  const token = String(accessToken || '').replace(/^oauth:/i, '').trim();
  if (!token) {
    return { valid: false, status: 401, message: 'Missing access token' };
  }
  try {
    const resp = await fetch(VALIDATE_URL, {
      headers: { Authorization: `OAuth ${token}` },
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 200) {
      return {
        valid: true,
        expires_in: Number(data.expires_in) || 0,
        client_id: data.client_id || '',
        login: String(data.login || '').toLowerCase(),
      };
    }
    if (resp.status === 401) {
      return { valid: false, status: 401, message: data.message || 'invalid access token' };
    }
    return { valid: null, status: resp.status, message: data.message || `HTTP ${resp.status}` };
  } catch (e) {
    return { valid: null, status: 0, message: e.message || 'Network error' };
  }
}

async function _refreshToken(refreshToken) {
  try {
    _assertConfigured();
    const resp = await fetch(`${_proxyBase()}/api/twitch/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 200 && data.access_token) {
      return { ok: true, data };
    }
    const invalid = resp.status === 400 || resp.status === 401;
    return {
      ok: false,
      invalid,
      status: resp.status,
      message: data.message || `HTTP ${resp.status}`,
    };
  } catch (e) {
    return {
      ok: false,
      invalid: false,
      status: 0,
      message: e.message || 'Network error',
    };
  }
}

async function refreshAccessToken(refreshToken) {
  const res = await _refreshToken(refreshToken);
  return res.ok ? res.data : null;
}

async function getUserInfo(accessToken) {
  const resp = await fetch(USERS_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Client-Id': TWITCH_CLIENT_ID,
    },
  });
  if (resp.status === 200) {
    const users = (await resp.json()).data || [];
    if (users.length) {
      const u = users[0];
      const login = (u.login || '').toLowerCase();
      return { login, display_name: u.display_name || login };
    }
  }
  return null;
}

function _accountToken(entry) {
  const token = (entry || {}).access_token || '';
  return token ? `oauth:${token}` : '';
}

async function refreshStoredTokens(bot) {
  const auth = bot.get('TWITCH_AUTH') || {};
  let changed = false;
  for (const key of ['bot']) {
    const entry = auth[key] || {};
    if (!entry.refresh_token) continue;
    const res = await _refreshToken(entry.refresh_token);
    if (res.ok && res.data.access_token) {
      entry.access_token = res.data.access_token;
      if (res.data.refresh_token) entry.refresh_token = res.data.refresh_token;
      delete entry.expired;
      changed = true;
    }
  }
  if (changed) {
    bot.set('TWITCH_AUTH', auth);
    bot.save();
  }
  return changed;
}

async function _ensureBotTokenImpl(bot, { forceRefresh = false } = {}) {
  const auth = bot.get('TWITCH_AUTH') || {};
  const entry = auth.bot;
  if (!entry || !entry.login || (!entry.access_token && !entry.refresh_token && !entry.expired)) {
    return { ok: false, reason: 'missing', message: 'Missing credentials. Set up Bot Config first.' };
  }

  if (entry.expired && !entry.refresh_token) {
    return {
      ok: false,
      reason: 'expired',
      message: 'Twitch session expired. Please sign in again in Bot Config.',
    };
  }

  let validation = null;
  if (!forceRefresh && entry.access_token) {
    validation = await validateToken(entry.access_token);
    if (validation.valid === true) {
      const sameClient = !validation.client_id || validation.client_id === TWITCH_CLIENT_ID;
      const sameLogin = !validation.login || validation.login === entry.login.toLowerCase();
      if (sameClient && sameLogin && validation.expires_in > MIN_VALID_SECONDS) {
        if (entry.expired) {
          delete entry.expired;
          bot.set('TWITCH_AUTH', auth);
          bot.save();
        }
        return { ok: true, refreshed: false };
      }
    } else if (validation.valid === null) {
      return {
        ok: false,
        reason: 'network',
        message: `Could not reach Twitch to verify token (${validation.message}).`,
      };
    }
  }

  if (!entry.refresh_token) {
    entry.expired = true;
    delete entry.access_token;
    bot.set('TWITCH_AUTH', auth);
    bot.save();
    return {
      ok: false,
      reason: 'expired',
      message: 'Twitch session expired and has no refresh token. Please sign in again in Bot Config.',
    };
  }

  const res = await _refreshToken(entry.refresh_token);
  if (res.ok) {
    entry.access_token = res.data.access_token;
    if (res.data.refresh_token) entry.refresh_token = res.data.refresh_token;
    delete entry.expired;
    bot.set('TWITCH_AUTH', auth);
    bot.save();
    return { ok: true, refreshed: true };
  }

  if (validation && validation.valid === true && (!validation.client_id || validation.client_id === TWITCH_CLIENT_ID)) {
    return { ok: true, refreshed: false };
  }

  if (res.invalid) {
    entry.expired = true;
    delete entry.access_token;
    delete entry.refresh_token;
    bot.set('TWITCH_AUTH', auth);
    bot.save();
    return {
      ok: false,
      reason: 'expired',
      message: `Twitch session expired (${res.message}). Please sign in again in Bot Config.`,
    };
  }

  return {
    ok: false,
    reason: 'network',
    message: `Could not refresh Twitch token (${res.message}).`,
  };
}

function ensureBotToken(bot, opts) {
  if (_ensureInFlight) return _ensureInFlight;
  _ensureInFlight = _ensureBotTokenImpl(bot, opts).finally(() => {
    _ensureInFlight = null;
  });
  return _ensureInFlight;
}

function getEffectiveSettings(bot) {
  const auth = bot.get('TWITCH_AUTH') || {};
  const botAccount = auth.bot || {};

  let nick = '';
  let token = '';
  if (botAccount.login && !botAccount.expired) {
    nick = botAccount.login;
    token = _accountToken(botAccount);
  }

  const channel = (bot.get('STREAMER_USER') || '').replace(/^#/, '').trim().toLowerCase();

  return {
    CHANNEL: channel,
    NICK: nick.trim().toLowerCase(),
    TOKEN: token.trim(),
  };
}

module.exports = {
  TWITCH_CLIENT_ID,
  AUTH_PROXY_URL,
  REDIRECT_URI,
  AuthError,
  startBrowserAuthFlow,
  exchangeCodeForToken,
  validateToken,
  refreshAccessToken,
  getUserInfo,
  refreshStoredTokens,
  ensureBotToken,
  getEffectiveSettings,
};
