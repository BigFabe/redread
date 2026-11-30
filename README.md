# redread

<img src="apps/web/public/logo.png" alt="redread — Your articles. Made for listening." width="160">

Self-hosted read-it-later app that turns articles into audio. An LLM prepares a listening version, a TTS provider speaks it, and episodes land in a private podcast feed. Includes a web app, a Chrome/Firefox extension, and an Android app.

> [!WARNING]
> redread has **no authentication**. Run it only on a trusted network (localhost, LAN, or a VPN such as Tailscale).

## Quick start

```sh
git clone https://github.com/BigFabe/redread.git && cd redread
cp .env.example .env   # add LLM/TTS keys here or later in the web app
docker compose up -d
```

Open http://127.0.0.1:3210. The podcast feed is at `/feed.xml`.

- `--build` builds from source instead of pulling `ghcr.io/bigfabe/redread`.
- `REDREAD_BIND` and `REDREAD_PORT` change the published address (default `127.0.0.1:3210`).
- Put machine-specific settings (networks, labels) in an untracked `compose.override.yaml`.

## Configuration

`.env` is the baseline (see [`.env.example`](.env.example)). Changes saved in the web app are stored in SQLite and take precedence until you select **Reset to .env**.

| Variable | Description |
| --- | --- |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | OpenAI-compatible LLM, e.g. OpenRouter |
| `LLM_HEADERS`, `LLM_PROMPT` | Extra request headers (JSON) and system prompt |
| `TTS_PROVIDER` | `openai` or `fish` |
| `TTS_URL`, `TTS_MODEL`, `TTS_API_KEY`, `TTS_VOICE` | TTS endpoint and default voice |
| `TTS_LANGUAGE_VOICES`, `TTS_CUSTOM_VOICES` | Voices by language, and named voices to pick from |
| `ARTICLE_CONCURRENCY`, `LLM_CONCURRENCY`, `TTS_CONCURRENCY`, `LLM_CHUNK_CHARS` | Processing limits |
| `PUBLIC_URL`, `FEED_TITLE` | Feed links and title |
| `UI_THEME` | `light`, `dark`, or `auto` |
| `DATA_DIR` | Data directory (`./data`, `/data` in Docker) |

## Clients

- **Browser extension:** [Chrome](https://github.com/BigFabe/redread/releases/latest/download/redread-chrome.zip) · [Firefox](https://github.com/BigFabe/redread/releases/latest/download/redread-firefox.zip) · [docs](apps/extension/README.md)
- **Android:** APK in [releases](https://github.com/BigFabe/redread/releases) · [docs](apps/android/README.md)
- **Podcast apps:** subscribe to `<your address>/feed.xml`

## Development

Requires Node.js 24+ and FFmpeg.

```sh
npm ci
npm run dev      # web app on :3210
npm run worker   # second terminal
npm run typecheck
```

| Path | Contents |
| --- | --- |
| `apps/web` | Next.js UI, API, feed |
| `apps/worker` | Processing queue (LLM → TTS → FFmpeg) |
| `apps/extension` | Browser extension |
| `apps/android` | Android app |
| `packages/core` | SQLite, extraction, pipeline |

## Data

All data (SQLite database and audio) is stored in `DATA_DIR`. To back it up, stop redread and copy that directory or the `redread-data` volume. API keys are stored unencrypted there and in `.env`.
