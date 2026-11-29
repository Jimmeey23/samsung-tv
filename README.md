# Samsung TV Web Remote

Mobile web remote for Samsung Tizen smart TVs (2016+). A small Node bridge runs on your LAN, serves the app, and talks to the TV over its WebSocket API (port 8002).

## Run

```bash
npm install
npm start
```

Open `http://<this-computer-LAN-IP>:8080` on your phone (same Wi‑Fi as TV). Add to Home Screen for full-screen app.

1. Settings → enter TV IP (TV: Settings → General → Network → Network Status → IP Settings).
2. Tap **Save & pair** → choose **Allow** on the TV.
3. Pairing token stored in `config.json` (git-ignored).

For Wake-on-LAN: enable TV *Settings → General → Network → Expert Settings → Power On with Mobile*, and set MAC.

## Features
D-pad, volume/channel hold-to-repeat, power, playback, color keys, numeric keypad, 12+ extra keys, custom `KEY_*` sender, swipe touchpad, text input to TV, open URL in TV browser, app launcher, Wake-on-LAN, live device info, haptics, PWA.

## Scrolling web pages & documents
- **Touch tab → Mode: Mouse** — drag on pad moves on-screen cursor (TV browser), tap = click.
- **Page ▲ / Page ▼** — scroll one screen (CH up/down, which Tizen browser maps to page scroll). Hold to keep scrolling.
- **Line ▲ / ▼** or swipe mode — fine scroll / move focus.
- **Open URL** field — launch any page straight in TV browser.

## Always-on / auto-connect

- The server keeps a live connection to the TV and reconnects every 20s if it drops.
- If the TV's IP changes, the server scans the local network and finds it again (matched by the TV's ID).
- To start the server at login and restart it on crash (macOS):

```bash
./scripts/install-autostart.sh
```

Tip: reserve the TV's IP in your router (DHCP reservation) for fastest reconnects.

## Use from anywhere (Vercel + ngrok)

- UI is deployed on Vercel: https://samsung-tv-remote-chi.vercel.app
- The Mac bridge is exposed via an ngrok tunnel (installed by `scripts/install-autostart.sh`).
- Requests through the tunnel need the PIN (auto-generated in `config.json`, or set `REMOTE_PIN`). 8 wrong tries lock that IP out for 15 min. LAN requests need no PIN.
- The full one-tap link (tunnel URL + PIN) is printed in `~/Library/Logs/samsung-remote.log` and changes when the tunnel URL changes. For a permanent URL, claim a free static domain in the ngrok dashboard and reinstall with `NGROK_DOMAIN=your-name.ngrok-free.app ./scripts/install-autostart.sh`.
