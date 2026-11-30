# redread

<img src="apps/web/public/logo.png" alt="redread — Your articles. Made for listening." width="160">

Turns articles into audio. An LLM prepares a listening version, a TTS provider speaks it, and the episodes land in a private podcast feed. Includes a web app, a browser extension, and an Android app.

> [!WARNING]
> redread has **no authentication**. Run it only on a trusted network (localhost, LAN, or a VPN such as Tailscale).

## Quick start

```sh
git clone https://github.com/BigFabe/redread.git
cd redread
docker compose up -d
```

Open http://127.0.0.1:3210 and enter your LLM and TTS providers under **Settings**. Alternatively, copy `.env.example` to `.env` and fill it in.

## Clients

- **Podcast apps:** subscribe to `http://<your-server>:3210/feed.xml`
- **Android:** APK in [releases](https://github.com/BigFabe/redread/releases), see [apps/android](apps/android/README.md)
- **Browser extension (Chrome/Firefox):** ZIP in [releases](https://github.com/BigFabe/redread/releases), see [apps/extension](apps/extension/README.md)

## Screenshots

<table>
  <tr>
    <td width="40%"><img src="docs/screenshots/library.png" alt="Library with player"></td>
    <td width="40%"><img src="docs/screenshots/article.png" alt="Article view"></td>
    <td width="20%"><img src="docs/screenshots/mobile.png" alt="Article view on mobile"></td>
  </tr>
</table>
