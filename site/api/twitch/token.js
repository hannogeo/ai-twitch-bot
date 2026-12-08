'use strict';

const { readJsonBody, forwardTwitchTokenRequest } = require('../_twitch');

const DEFAULT_REDIRECT_URI = 'http://localhost:39124/callback';

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ message: 'Method not allowed' });
  }

  const body = await readJsonBody(req);
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!code || code.length > 512) {
    return res.status(400).json({ message: 'Missing or invalid authorization code.' });
  }

  const allowedRedirect = process.env.TWITCH_REDIRECT_URI || DEFAULT_REDIRECT_URI;
  const redirectUri = typeof body.redirect_uri === 'string' && body.redirect_uri.trim()
    ? body.redirect_uri.trim()
    : allowedRedirect;

  if (redirectUri !== allowedRedirect) {
    return res.status(400).json({ message: 'Invalid redirect_uri.' });
  }

  return forwardTwitchTokenRequest(res, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
};
