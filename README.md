# redread

<img src="apps/web/public/logo.png" alt="redread — Your articles. Made for listening." width="160">

Turns articles into audio. An LLM prepares a listening version, a TTS provider speaks it, and the episodes land in a private podcast feed. Includes a web app, a browser extension, and an Android app.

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

## Clients

- **Browser extension:** [apps/extension](apps/extension/README.md)
- **Android:** APK in [releases](https://github.com/BigFabe/redread/releases), see [apps/android](apps/android/README.md)
- **Podcast apps:** subscribe to `<your address>/feed.xml`
