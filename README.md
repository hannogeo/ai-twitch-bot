# AI Twitch Bot

An Electron desktop app that runs an AI chatbot inside Twitch chat. The bot signs in with its account and can join any channel you point it at.

## What it does

- Joins a Twitch channel and replies to viewers automatically.
- Triggers on @mention, on commands, or on direct replies.
- Searches the web for time-sensitive questions.
- Lets you set a personality and short notes about regular chatters.
- Enforces a configurable message length limit so messages always fit in Twitch chat.
- Keeps running in the system tray when you close the window, so the bot stays live (can be turned off in About).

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
- `ui_config.json` holds app behavior, such as whether closing the window keeps the app in the system tray (`close_to_tray`).

`TWITCH_AUTH` stores the bot account's tokens from the device flow, and the app refreshes them automatically. If a refresh ever stops working, sign out and sign in again to get fresh tokens. Old tokens issued by a previous client version cannot be refreshed.

## License

MIT. See `LICENSE`.