'use strict';

const { readJsonBody, forwardTwitchTokenRequest } = require('../_twitch');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ message: 'Method not allowed' });
  }

  const body = await readJsonBody(req);
  const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token.trim() : '';
  if (!refreshToken || refreshToken.length > 512) {
    return res.status(400).json({ message: 'Missing or invalid refresh_token.' });
  }

  return forwardTwitchTokenRequest(res, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
};
