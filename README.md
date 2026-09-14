# AI Twitch Bot

An Electron desktop app that runs an AI chatbot inside Twitch chat. The bot signs in with its account and can join any channel you point it at.

## What it does

- Joins a Twitch channel and replies to viewers automatically.
- Triggers on @mention, on commands, or on direct replies.
- Searches the web for time-sensitive questions.
- Lets you set a personality and short notes about regular chatters.
- Enforces a configurable message length limit so messages always fit in Twitch chat.

## Requirements

- Windows 10 or 11.
- A Twitch account for the bot.
- A free Groq API key.
- Node.js 20+ only if you run from source (see Development).

## User quick start

1. Download the latest release from GitHub Releases.
2. Run the installer.
3. Sign in with your bot account. The app starts a Twitch device flow, so you only approve it on a page; you never paste tokens.
4. Type the channel name where the bot should chat.
5. Add a Groq API key.
6. Press start.

If the bot was running when you closed the app, it reconnects automatically on the next launch. Tokens are refreshed before connecting.

## Configuration

Settings live in `data/` as JSON next to the app. In a packaged install that is the app data directory (`%LOCALAPPDATA%\AI Twitch Bot\data`). When running from source it is `src/data`.

- `bot_config.json` holds triggers, the streamer channel (`STREAMER_USER`), the Twitch auth (`TWITCH_AUTH`), connect/disconnect messages, and commands.
- `ai_config.json` holds the Groq API key, system instruction, per-chatter context, and the message length limit (`max_chars`).

`TWITCH_AUTH` stores the bot account's tokens from the device flow, and the app refreshes them automatically. If a refresh ever stops working, sign out and sign in again to get fresh tokens. Old tokens issued by a previous client version cannot be refreshed.

## Development

Run everything from inside `src/`. The repo root intentionally has no package.json.

```
cd src
npm install
npm start
npm run check
```

`npm run check` syntax-checks `main.js`, `preload.js`, and `renderer/app.js`. If you touch files in `lib/`, also run `node --check lib/<file>.js` for those.

### Architecture

- `main.js` - Electron main process. IPC handlers, auth, connect/disconnect lifecycle, updates.
- `preload.js` - exposes the renderer bridge as `window.api`. The renderer has no Node access.
- `renderer/` - `index.html`, `app.js`, `styles.css`.
- `lib/config.js` - JSON-backed config objects (`makeConfig`, `JsonConfig`).
- `lib/twitch-auth.js` - Twitch OAuth device flow and token refresh. The client is public, so no secret is embedded and refresh works with client id + refresh token only.
- `lib/irc.js` - raw IRC client (TLS to `irc.chat.twitch.tv:6697`), rate limiting, message parsing.
- `lib/ai.js` - Groq client, prompt building, and the search-vs-chat decision step.
- `lib/search.js` - DuckDuckGo search wrapper used for time-sensitive questions.
- `lib/updater.js` - in-app auto update.

### Releasing

The version lives in four files and must be bumped together:

- `version.json` (repo root)
- `src/version.json`
- `src/package.json`
- `installer.iss`

Releases are tag-driven. Push a `vX.Y.Z` tag and CI builds the Windows app, zips it, and uploads it as a GitHub Release. The zip must contain the `AITwitchBot/` folder at its root; the in-app updater depends on that layout.

The in-app updater downloads that zip, extracts it, and applies it through a Windows scheduled task so the update survives the app quitting. This is the most fragile part of the codebase. If you change the update path, test a full update end to end before pushing.

## Project layout

```
.
├── site/            # Static marketing page (no build step)
├── src/             # The Electron app
│   ├── main.js      # Main process entry
│   ├── preload.js   # window.api bridge
│   ├── lib/         # config, twitch-auth, irc, ai, search, updater
│   ├── renderer/    # index.html, app.js, styles.css
│   └── data/        # Runtime JSON config (gitignored)
├── installer.iss    # Inno Setup installer script
└── version.json     # Root version reference
```

## License

MIT. See `LICENSE`.