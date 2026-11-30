# redread

<img src="apps/web/public/logo.png" alt="redread — Your articles. Made for listening." width="160">

**Your articles, made for listening.** redread is a self-hosted read-it-later library that turns saved articles into audio: an LLM prepares a listening version of the text, a TTS provider speaks it, and the result lands in a private podcast feed.

It comes with a responsive web app, browser extensions for Chrome and Firefox, and a native Android app with share integration and background playback.

> [!WARNING]
> redread is a single-user app **without authentication**. Anyone who can reach it can read, delete, and import articles and trigger paid model calls. Run it only on a trusted network: localhost, your LAN, or a private VPN such as Tailscale or WireGuard. Do not expose it to the public internet without an authenticating reverse proxy in front of it.

## Features

- **Import** from a URL, pasted text, the browser extension, or Android's share menu. Pages are extracted with Mozilla Readability and converted to Markdown, keeping headings, lists, quotes, code, and tables.
- **Listening versions**: an LLM rewrites each article for speech (no navigation, citation markers, or table dumps; numbers written out). The original and the listening version are stored separately, and the listening version can be edited.
- **Audio** via any OpenAI-compatible `/audio/speech` endpoint or Fish Audio, with a voice per detected article language and named custom voices.
- **Podcast feed** at `/feed.xml` with artwork and HTTP range support for audio, so any podcast app can subscribe.
- **Synced playback progress** between the web player and the Android app, including offline checkpoints.
- **Robust processing**: a persistent SQLite queue with configurable concurrency, ordered results, and cached steps, so a failed run resumes without repeating successful LLM or TTS calls.
- **No models configured?** Articles are saved as drafts; nothing is simulated.

## Quick start (Docker)

Requirements: Docker with the Compose plugin.

```sh
git clone https://github.com/BigFabe/redread.git
cd redread
cp .env.example .env    # then fill in your LLM and TTS settings (or do it later in the web app)
chmod 600 .env
docker compose up -d
```

Open **http://127.0.0.1:3210**. All settings can also be entered in the web app under **Settings**.

- `docker compose up -d` pulls the prebuilt image `ghcr.io/bigfabe/redread:latest` (linux/amd64). Use `docker compose up -d --build` to build from your checkout instead, or set `REDREAD_IMAGE` to pin another tag (`X.Y.Z`, `X.Y`, `latest`, or `edge` for `main`).
- The port is published on `127.0.0.1` only. Change it with `REDREAD_PORT`, or set `REDREAD_BIND=0.0.0.0` to listen on all interfaces of a trusted network. Both can go in `.env`.
- Data lives in the `redread-data` volume. One container runs both the web app and the worker.
- For anything specific to your machine (reverse-proxy networks, labels, container name), create a `compose.override.yaml` next to `compose.yaml`. Compose merges it automatically, and it is ignored by Git. Example:

  ```yaml
  services:
    redread:
      networks: [default, proxy]
  networks:
    proxy:
      external: true
  ```

After editing `.env`, run `docker compose up -d` again to recreate the container.

### Remote access

redread works over any network your devices can reach it on. Common setups:

- **Tailscale**: `tailscale serve --bg 3210` exposes the local port to your tailnet over HTTPS.
- **Reverse proxy** (Caddy, nginx, Traefik) on a private network, ideally with authentication.

Set `PUBLIC_URL` (or **Settings → Your podcast → Accessible app URL**) to the address your devices use, so that RSS links work in podcast apps. Without it, feed links use the address of the request. Podcast apps that fetch feeds through their own servers cannot reach a private instance; use an app that fetches directly on the device.

## Configuration

Configuration has two layers:

1. **`.env`** is the persistent baseline. Start from [`.env.example`](.env.example).
2. **Web app settings** (stored in SQLite) override `.env` and survive restarts until you select **Reset to .env**. Only values that differ from the baseline are stored. The web app never writes to `.env`.

Every option is available in both places. Variables already set in the process environment take precedence over the file.

| Variable | Default | Description |
| --- | --- | --- |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible base URL (e.g. `https://openrouter.ai/api/v1`). |
| `LLM_MODEL` | | Model used for language detection and listening versions. |
| `LLM_API_KEY` | | API key for the LLM provider. |
| `LLM_HEADERS` | | Optional JSON object of extra request headers. `{{session_id}}` is replaced by an ID that stays stable per processing run. |
| `LLM_PROMPT` | built-in | System prompt for preparing the listening version. |
| `TTS_PROVIDER` | `openai` | `openai` (any OpenAI-compatible `/audio/speech`) or `fish` (Fish Audio). |
| `TTS_URL` | `https://api.openai.com/v1` | `openai`: base URL, usually ending in `/v1`. `fish`: the full `/v1/tts` URL. |
| `TTS_MODEL` | | TTS model. |
| `TTS_API_KEY` | | API key for the TTS provider. |
| `TTS_VOICE` | `alloy` | Default voice: an OpenAI voice ID or a Fish `reference_id`. |
| `TTS_LANGUAGE_VOICES` | `{}` | Voices by language, e.g. `{"de":"voice-de","en":"voice-en"}`. |
| `TTS_CUSTOM_VOICES` | `[]` | Named voices offered in the web app and extension, e.g. `[{"name":"Narrator","voice":"id"}]`. |
| `TTS_FISH_NORMALIZE` | `false` | Fish only: let Fish normalize text (redread already prepares it). |
| `TTS_FISH_TEMPERATURE` | `0.4` | Fish only: sampling temperature between 0 and 1. |
| `ARTICLE_CONCURRENCY` | `2` | Articles processed at the same time (1–8). |
| `LLM_CONCURRENCY` | `3` | Concurrent LLM calls across all articles (1–32); also the target number of LLM sections per article. |
| `TTS_CONCURRENCY` | `2` | Concurrent TTS calls across all articles (1–32); also the target number of audio sections per article. |
| `LLM_CHUNK_CHARS` | `3000` | Maximum LLM section length in characters (1000–12000). |
| `PUBLIC_URL` | request origin | Address used for links in the RSS feed. |
| `FEED_TITLE` | `redread · My Articles` | Podcast feed title. |
| `UI_THEME` | `light` | `light`, `dark`, or `auto`. |
| `DATA_DIR` | `./data` (`/data` in Docker) | Location of the database and audio files. |
| `REDREAD_ENV_FILE` | | Absolute path to an alternative `.env` file; an empty value disables loading. |

Docker Compose additionally reads `REDREAD_IMAGE`, `REDREAD_BIND`, and `REDREAD_PORT` (see [Quick start](#quick-start-docker)).

### Voices and languages

Before preparing the text, the LLM detects the article's predominant language once. Audio then uses, in this order: the voice chosen for that article (web app, extension, or Android), the voice mapped to the language (`en-US` falls back to `en`), and finally `TTS_VOICE`. The detected language is stored with the article; **Process again** detects it again and applies the current mappings. Voice IDs must match the active TTS provider.

### Concurrency

Concurrency limits apply globally within the single worker and can be changed in Settings without a restart; calls already in progress are not cancelled. Models, prompt, voice, and chunk length are captured when an article starts. After an error, no new chunks are started, but successful results are kept, so retrying continues where it stopped. If your provider responds with HTTP 429, lower the concurrency. Run only **one worker process** per data directory.

## Clients

### Browser extension

[Download for Chrome](https://github.com/BigFabe/redread/releases/latest/download/redread-chrome.zip) · [Download for Firefox](https://github.com/BigFabe/redread/releases/latest/download/redread-firefox.zip)

Sends the open page, including its extracted text, to your server with one click and starts processing. The Firefox build is not signed yet and can only be installed as a temporary add-on. Details: [apps/extension/README.md](apps/extension/README.md).

### Android app

Imports articles from the share menu and plays episodes with background playback, lock-screen controls, and progress synced with the web player. APKs are attached to [GitHub releases](https://github.com/BigFabe/redread/releases). Build instructions: [apps/android/README.md](apps/android/README.md).

### Podcast apps

Subscribe to `<your redread address>/feed.xml`.

## Playback sync

Progress is stored per audio generation, so a re-generated episode starts fresh while archived versions keep their position. Players checkpoint locally every five seconds and sync with the server about every ten seconds, plus immediately on pause, seek, completion, and playback start. Pending updates survive restarts and retry with backoff. When devices disagree, the most recent listening change wins; a paused player never overwrites a newer position. Resuming replays the preceding ten seconds without changing the stored position. Completion is tracked separately and cleared on replay.

The server checks revisions and idempotency receipts to resolve conflicts. This is conflict protection, not authentication.

## Development

Requirements: Node.js 24+, npm, and FFmpeg (including `ffprobe`).

```sh
npm ci
npm run dev        # web app on http://127.0.0.1:3210
npm run worker     # in a second terminal
```

Both processes load `.env` from the repository root and use `./data` by default. If you start them from other directories, set the same absolute `DATA_DIR` for both.

```sh
npm run build && npm start   # production web app
npm run typecheck
npm run extension:build      # browser extension (requires zip)
./apps/android/build.sh      # Android APK (requires JDK 17+ and the Android SDK)
```

### Project layout

```text
apps/web/          Next.js: UI, REST API, RSS feed, audio delivery
apps/worker/       Processing queue: LLM → TTS → FFmpeg
apps/extension/    Chrome/Firefox extension (shared code base)
apps/android/      Native Android app
packages/core/     SQLite, extraction, processing pipeline, shared types
scripts/           Container entry point that runs web app and worker together
```

TypeScript with npm workspaces. SQLite is used directly through `node:sqlite`, with no ORM or external queue. Fonts are served locally.

### Releases and CI

- Every push to `main` publishes the `edge` image to GHCR; tags `vX.Y.Z` publish `X.Y.Z`, `X.Y`, and `latest`. Forks publish to `ghcr.io/<owner>/<repo>` automatically.
- Tags `vX.Y.Z` also typecheck and build the web app and attach the Android APK to the GitHub release.

## Data and backups

- `redread.sqlite`: articles, status, settings, and playback progress.
- `articles/<id>/`: original text, listening version, `episode.mp3`, and cached chunks.

Both live in the data directory (`./data` locally, the `redread-data` volume in Docker). To back up, stop redread and copy the whole directory or volume.

## Security notes

- There is no authentication (see the warning above).
- API keys are never returned by the API, but they are stored **unencrypted** in `.env` or SQLite. Database journals and backups may contain old values. Keep `.env` and the data directory private.
- URL imports block private and special IP addresses, including after DNS resolution and redirects. Model endpoints may deliberately point to internal addresses, for example for local models.
- Imports do not run website JavaScript. For paywalled, login-protected, or client-rendered pages, use the browser extension or paste the text.
- LLM output can deviate from the source. The original is always kept for comparison.
