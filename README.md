# Best Image

A small Tee K.O.-style party game played in the browser. Everyone uploads
images from their phone, the images fight in a single-elimination bracket on the
big screen, and everyone votes on every match-up. No music, no timers, no
accounts, no database.

- **Main screen** (`/host`) — the game: lobby, image counter, the bracket, the
  tiebreaker wheel, the champion. View-only; put it on a TV and/or stream it.
  Every open main screen **opens its own lobby** with its own 4-letter room code,
  so several games can run at the same time.
- **Phones** (`/`) — join a lobby with its room code, pick a name and avatar,
  upload as many images as you like (pick a batch, each photo becomes a square
  with white padding automatically), vote on every match.
- **VIP phone** — one player's phone also drives the game (Start, Reveal, Next,
  Play again, New game, Kick, Make VIP). The first player to join is the VIP.

## Run it locally

Needs Node 22 or newer (24 is what the Docker image uses).

```bash
npm install
npm start
```

Then open:

- <http://localhost:3000/host> — the main screen (each tab = a new lobby)
- <http://localhost:3000/> — a phone (open it in a few tabs, or use real phones
  on the same network)

The main screen shows its room code, the join URL and a QR code. Opening `/host`
in a new tab creates another lobby with another code; refreshing it re-attaches
to the same game, and `/host?code=ABCD` attaches to a specific lobby (e.g. a
second screen for the same game).

### Tests

```bash
npm test          # node:test — bracket, tiebreak weights, phase machine
npm run smoke     # scripted 3-player game against a running server
```

`npm run smoke` expects a server on `http://localhost:3000` (override with
`BASE_URL`). It checks two lobbies at once, then connects a host plus 4 players,
plays a whole tournament (alternating ties and sweeps) and finishes with Play
again and New game.

## How to play

1. **Lobby** — everyone joins and picks a name and (optionally) a photo. Anyone
   who joined is in, so there is no ready step: the VIP presses **Start game**
   once 2+ players have joined.
2. **Submit** — everyone adds images — one at a time or a whole batch at once.
   There is no limit per player; each file is turned into a 512×512 JPEG with
   the whole picture fitted inside and white padding filling the gaps (no
   cropper). Press **Done** when finished. The VIP presses **Start
   tournament** (at least 2 images are needed).
3. **Tournament** — the images are shuffled into a bracket (byes if the count
   isn't a power of two, no same-player pairings in round 1).
   - **Voting:** phones show the two images as big tap targets. You can change
     your vote; a changed vote takes the new time. Images are anonymous. The
     main screen shows only the vote count.
   - The VIP presses **Reveal** at any time.
   - **Result:** the main screen shows the score and reveals who submitted what.
     Phones only say "Look at the main screen" — so a stream delay never
     spoils anything.
   - The VIP presses **Next match**.
4. **Tiebreaker** — on a tie the main screen shows a wheel with one slice per
   voter. After a beat, `SPEED BONUS!` appears and the slices resize: the
   fastest voter's slice is twice the slowest voter's. The wheel spins and
   lands on a slice; that voter's pick wins. The server picks the outcome, the
   animation only shows it. A 0–0 tie uses a plain two-slice A/B wheel.
5. **Champion** — winning image, submitter and their path through the bracket.
   The VIP can **Play again** (same players, back to Submit with fresh images)
   or **New game** (back to the Lobby; players and avatars stay, images clear).

## Configuration

| Env var | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `ROOM_CODE` | random | Code for the **first** lobby opened on a fresh server; every other lobby gets a random 4-letter code |
| `PUBLIC_URL` | derived from the request | Public base URL used for the QR code and join link, e.g. `https://arcade.micool.dev/best-image-ko` |
| `HIDE_JOIN_INFO` | unset | `1` hides the QR code, join URL and room code on the main screen (for public streams) |

Everything else is automatic: if `PUBLIC_URL` is unset the server builds the
join URL from the request host and the `X-Forwarded-Prefix` header, so the app
works under a sub-path behind a reverse proxy. All client URLs are relative.

## Deploy on the NAS (Docker + Caddy + Cloudflare tunnel)

```bash
cp docker-compose.caddy.example.yml docker-compose.yml
cp Caddyfile.example Caddyfile
docker compose up -d --build
```

The examples are already set up for `arcade.micool.dev`:

- Main screen: <https://arcade.micool.dev/best-image-ko/host>
- Phones: `https://arcade.micool.dev/best-image-ko/?code=ABCD` (the QR code on the
  main screen encodes this)

So:

- Caddy listens on `:8080` on the NAS (mapped to `:80` in the container) and
  serves the game under `/best-image-ko` with `handle_path`, adding
  `X-Forwarded-Prefix: /best-image-ko`. WebSockets proxy automatically.
- `PUBLIC_URL` in `docker-compose.yml` is `https://arcade.micool.dev/best-image-ko`
  and must match what people actually reach (it is what the QR code and join
  link point at).
- The game publishes no port and mounts no volumes.
- In Cloudflare, point `arcade.micool.dev` at `http://<nas-ip>:8080`.
  Cloudflare terminates HTTPS.
- More games = another `handle_path` block in the `Caddyfile`.

### Cloudflare tunnel

Dashboard-managed tunnel: **Zero Trust → Networks → Tunnels → your tunnel →
Public hostname → Add a public hostname**

| Field | Value |
| --- | --- |
| Subdomain | `arcade` |
| Domain | `micool.dev` |
| Service type | `HTTP` |
| URL | `<nas-ip>:8080` |

Locally-managed tunnel (`~/.cloudflared/config.yml` on the machine running
`cloudflared`):

```yaml
ingress:
  - hostname: arcade.micool.dev
    service: http://<nas-ip>:8080
  - service: http_status:404
```

Then `cloudflared tunnel route dns <tunnel> arcade.micool.dev` (dashboard
tunnels do this automatically). WebSockets need no extra setting — Cloudflare
tunnels proxy them by default, and Socket.IO falls back to polling if anything
blocks them. Check it came up with:

```bash
curl https://arcade.micool.dev/best-image-ko/health   # {"ok":true,...}
```

### Already running Caddy for other games?

Then don't start the `caddy` service above. Add this block to your existing
`Caddyfile` (next to the other `handle_path` blocks), put the `best-image-ko`
service on the same Docker network as that Caddy, and only bring up the game:

```bash
docker compose up -d --build best-image-ko
```

### Updating

```bash
git pull            # or copy the new files over
docker compose up -d --build best-image-ko
```

For a quick single-container test: `docker compose up --build` with
`docker-compose.yml` (publishes `3000:3000`).

### Auto-deploy on push (GitHub Actions, same pattern as dennou-sama)

`.github/workflows/deploy.yml` runs `scripts/deploy.sh` on a self-hosted runner
on the NAS: `git pull --ff-only`, `docker compose up -d --build`, then wait for
the container's healthcheck. It is inert until `DEPLOY_TARGET=nas` is set.

GitHub runners are registered per repository, so this repo needs its own runner
registration on the NAS (next to the dennou-sama one — same label, own install
dir):

```bash
# one-time, on the NAS over SSH
git clone https://github.com/michaeldchin/best-image-ko.git /volume1/docker/best-image-ko
cd /volume1/docker/best-image-ko
sudo bash scripts/setup-runner.sh <github-pat>   # PAT with "Administration: Read and write" on this repo
```

Then, in the GitHub repo: **Settings → Secrets and variables → Actions →
Variables** → add `DEPLOY_TARGET = nas` (optionally `DEPLOY_APP_DIR`, default
`/volume1/docker/best-image-ko`).

On the first deploy `scripts/deploy.sh` copies `docker-compose.caddy.example.yml`
→ `docker-compose.yml` (and `Caddyfile.example` → `Caddyfile`) if they are
missing, and never overwrites them afterwards — both are gitignored, so edits
on the NAS stick. Change those two files on the NAS (domain, network, published
ports) rather than in the repo.

No runner? `scripts/deploy.sh` is also safe to run by hand over SSH, and a
cron job can poll instead of using Actions (as in dennou-sama):

```cron
*/2 * * * * cd /volume1/docker/best-image-ko && ./scripts/deploy.sh >> /tmp/best-image-ko-deploy.log 2>&1
```

## Notes

- **No state on disk.** Players, images and the bracket live in memory, in one
  room per lobby. A lobby is created when a main screen opens `/host`, and is
  dropped 5 minutes after the last screen and phone leave it (its images go
  with it). A container restart loses every running game; `restart:
  unless-stopped` brings it back for the next ones.
- **Reconnects** — phones remember who they are in `localStorage` (a player id
  and a random token), so sleep, refresh or switching from Wi-Fi to cellular
  brings you straight back into the game.
- **Uploads** are re-encoded on the phone: always a 512×512 JPEG (images are
  auto-fitted as a square with white padding, avatars go through the manual
  cropper), which keeps them small and strips EXIF/GPS. The server accepts only
  JPEGs up to 1.5 MB, allows any number of images per player, and deletes
  images when the game moves on.
- **VIP handoff** — the VIP can give control to someone else, and if the VIP's
  phone stays disconnected for 15 seconds control passes to the next connected
  player.
- **Cheating** — there are no logins. The room code keeps strangers out; the
  vote timer runs on the server, so the tiebreaker can't be gamed from a phone.

## Files

```
best-image-ko/
  package.json
  server.js          Express + Socket.IO wiring, rooms, room/VIP checks, image store, routes
  game.js            pure game logic: phases, bracket, votes, tiebreak weights
  game.test.js       node:test tests for the bracket/tiebreak/phase machine
  smoke.js           scripted game against a running server (incl. two lobbies at once)
  public/
    host.html host.js    main screen (view-only)
    play.html play.js    phone screen (players + VIP controls)
    cropper.js           shared square cropper (512×512 JPEG)
    wheel.js             tiebreaker wheel drawing + spin
    anim.js              random entrance animations, once per key
    style.css            one small stylesheet
  Dockerfile
  docker-compose.yml
  docker-compose.caddy.example.yml
  Caddyfile.example
```

Routes: `GET /` (phone), `GET /host` (main screen), `GET /img/:id`,
`GET /qr.svg?code=ABCD`, `GET /health` (`{"ok":true,"rooms":2}`). Everything
else is Socket.IO, and every state change sends a full snapshot to each client
in that room: the main screen gets the results, phones never do.
