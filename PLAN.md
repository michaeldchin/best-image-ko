# Best Meme — Plan

 

A small Tee K.O.-style party game, played in the browser. Also no music

 

- **Main screen** (`/host`): shows the game. It can be on a TV in the room and/or streamed (Discord, etc.) to remote friends. It is **view-only**: nobody needs to touch it.

- **Phones** (`/`): every player joins from their own device, local or remote. Players set a name and avatar, upload images and vote.

- **VIP phone**: one player's phone also controls the game (Start, Next, etc.), like Jackbox's VIP.

- **Hosting:** a Docker container on the UGREEN NAS behind **Caddy** (path-based, so several games can share one domain), reached through the Cloudflare tunnel.

 

**Status: v1 is built** (see §9 for what was built, how it differs from the original plan, and known issues). **Guiding principle: minimal, fast, easy to use.** Clean minimal pages, few taps, no timers, no accounts, no database. It's built for one group of friends, not a big audience.

 

---

 

## 1. Game flow

 

```

LOBBY ──► SUBMIT ──► TOURNAMENT ──► CHAMPION ──► (Play again → SUBMIT, or New game → LOBBY)

```

 

The VIP drives every transition with one big button on their phone. **There are no timers anywhere.**

 

### 1.1 Lobby

- **Main screen:** title, join URL (large text), QR code (for people in the room), room code, and a **player grid of large square avatars with the name underneath** (sized for up to 16 players; VIP ★, ready/done status, offline players faded).

- **Phone:** type a name (max 16 chars), optionally add a profile picture (square cropper, §3), then press **Ready**. Players can edit their name or avatar until the game starts.

- **VIP:** the first player to join becomes VIP. Their phone shows **Start game** once 2 or more players have joined. If anyone isn't ready, it asks "2 players not ready, start anyway?" so one AFK remote friend can't block everyone.

 

### 1.2 Submit

- Each phone shows 3 empty slots. Tapping a slot opens the file picker, then the cropper, then uploads.

- Each slot shows a thumbnail with **Remove**, so players can change their picks. When finished they press **Done** (optional).

- **Main screen:** a big **total image counter** (`IMAGES: 14`), plus the same player grid showing each player's progress (`2/3 · done`). The images themselves are **not** shown here, so nothing is spoiled.

- **VIP:** **Start tournament** is enabled once 2 or more images exist. It asks for confirmation if some players aren't Done.

 

### 1.3 Tournament (single-elimination 1v1 knockouts)

- The images are shuffled into a bracket. If the count isn't a power of 2, random images get a **bye** into round 2. Round 1 avoids pairing two images from the same player where it can.

- Each match has two states, and the VIP's **Next** button moves between them:

  1. **Voting**

     - Main screen: image A vs image B, `Round 2 · Match 3 of 4`, `Images left: 9`, and `Votes: 5 / 7`. It shows only the vote count, never the split.

     - Phones: both images as big tap targets. **You can change your vote**, but the new vote takes the new time, so switching costs you speed. Anyone can vote, including on their own image.

     - Images are **anonymous**: no names during voting.

     - The VIP can press **Next** at any time, even if not everyone has voted. Their button shows `Reveal (5/7 voted)`.

  2. **Result**

     - Main screen: the vote split (`4 – 3`), the winner highlighted, and **who submitted each image**, now revealed.

     - If the votes are tied, the **tiebreaker wheel** runs first (§1.5).

     - Phones: "Look at the main screen." Phones never show results, so remote friends on a stream delay don't get spoilers.

     - The VIP presses **Next match**.

 

### 1.4 Champion

- Main screen: the winning image (large), the submitter's avatar and name, and their path through the bracket (`beat X, beat Y, beat Z`).

- VIP: **Play again** (same players, back to SUBMIT with fresh images) or **New game** (back to LOBBY, everything cleared).

 

### 1.5 Tiebreaker wheel

Used when a match is tied, for example 3–3.

 

1. **Equal wheel.** The main screen shows `TIE!` and a pie wheel with **one slice per voter**. Each slice is shaded for the side that player voted for (A or B) and labelled with their name. All slices start the same size. The speed mechanic is not mentioned yet.

2. **Speed bonus reveal.** After about 1.5s, the text **`SPEED BONUS!`** appears and the slices resize to their speed weights. This is a quick, simple animation.

3. **Spin.** The wheel spins and lands on a slice. That voter's pick wins the match.

 

**Weights**

- `t` is how long each voter took, measured **on the server** from when the match opened until their vote arrived. That stops cheating and needs no clock sync.

- `weight = 2 − (t − t_fastest) / (t_slowest − t_fastest)`. The fastest voter gets 2.0, the slowest 1.0, and everyone else falls linearly in between. If everyone has the same time, all weights are 1.

- Non-voters get no slice.

- A side's chance to win = its voters' total weight ÷ the total weight of all slices.

 

**Rules**

- The **server** picks the outcome by a weighted random draw, then tells the main screen which slice to land on. The animation only shows the result, so it can't affect it.

- **0–0 tie** (nobody voted): show a 2-slice A/B wheel with equal slices and skip the speed bonus step.

- When the result is ready, the VIP's phone shows **Next match**. The VIP should wait for the wheel to stop on the stream they're watching.

 

---

 

## 2. Tech approach

 

The app is one small Node process with plain HTML pages: no build step and no frontend framework. Only 3 runtime dependencies.

 

| Piece | Choice | Why |

|---|---|---|

| Server | Node 24 + Express | Serves the pages and holds the game state in memory |

| Realtime | Socket.IO | Push updates and auto-reconnect; falls back to polling if WebSockets are blocked |

| QR code | `qrcode` npm package | Join QR on the main screen |

| Frontend | Plain HTML, vanilla JS, one small CSS file (relative URLs so it works under a sub-path) | No build step; loads fast |

| Cropper + wheel | Hand-written `<canvas>` code | No libraries needed; both are small |

| Storage | In memory (Map: image id → JPEG buffer) | Friends-sized; a restart means a new game |

| Deploy | Docker (`node:24-alpine`) behind Caddy + the Cloudflare tunnel | Fits the existing NAS setup; Caddy lets several games share one domain |

 

### 2.1 Folder layout

```

best-image-ko/

  package.json

  server.js          # express + socket.io wiring, auth/VIP checks

  game.js            # pure game logic: phases, bracket, votes, tiebreak weights

  game.test.js       # node:test tests for bracket/tiebreak logic

  smoke.js           # scripted 3-player game against a running server

  public/

    host.html / host.js    # main screen (view-only)

    play.html / play.js    # phone screen (players + VIP controls)

    cropper.js             # shared square cropper

    wheel.js               # tiebreaker wheel drawing/spin

    anim.js                # random entrance animations (each plays once per key)

    style.css

  Dockerfile

  docker-compose.yml               # game alone, port 3000

  docker-compose.caddy.example.yml # Caddy + game stack for the NAS

  Caddyfile.example

  README.md          # run locally, deploy to NAS, how to play

```

 

### 2.2 Routes

- `GET /` → phone page. The QR code and join link point here.

- `GET /host` → main screen.

- `GET /img/:id` → an uploaded image. IDs are random and unguessable, and meme images are deleted on Play again / New game.

- `GET /qr.svg` → QR code for `<base url>/?code=ROOM`.

- `GET /health` → used by the Docker healthcheck.

- Everything else goes over Socket.IO. Images are sent as binary JPEGs, ~50–150 KB each after the phone resizes them.

- **All client URLs are relative** (`img/..`, `qr.svg`, `socket.io/`), so the app can live under `/best-image-ko/` behind Caddy's `handle_path`.

 

### 2.3 State model (server, in memory)

```

game = {

  roomCode: 'ABCD',

  phase: 'lobby' | 'submit' | 'tournament' | 'champion',

  vipId: playerId,

  players: { [playerId]: { name, avatarImgId, ready, done, connected, token } },

  images:  { [imgId]: { ownerId } },

  bracket: {

    rounds: [[ { a, b, winner, votes: { [playerId]: { side, ms } }, tiebreak? } ]],

    round, match, matchState: 'voting' | 'result', openedAt

  }

}

```

 

### 2.4 Socket events (sketch)

| Direction | Event | Notes |

|---|---|---|

| phone → server | `join {code, name, playerId?, token?}` | `playerId` and `token` live in localStorage and are used to reconnect |

| phone → server | `setName`, `setReady`, `setDone`, `setAvatar`, `addMeme`, `removeMeme`, `vote` | `vote` can be repeated; the newest vote and its server time count |

| host page → server | `hostHello` | Registers the main screen to receive host snapshots |

| VIP → server | `start`, `startTournament`, `next`, `playAgain`, `newGame`, `kick`, `giveVip` | The server checks that the sender is the VIP |

| server → main screen | `state` | Full snapshot, including tiebreak slices, weights and the landing slice |

| server → each phone | `state` | Sanitized snapshot: no vote splits, no owner names during voting, no results |

 

Sending a **full snapshot** on every change is fine at this size and avoids sync bugs. Each client just re-renders.

 

### 2.5 Deployment (UGREEN NAS + Caddy + Cloudflare tunnel)

- `Dockerfile`: `node:24-alpine`, `npm ci --omit=dev`, runs as the non-root `node` user, `EXPOSE 3000`, `HEALTHCHECK` on `/health`.

- `docker-compose.caddy.example.yml`: Caddy (`:8080` → `:80`) + the game on a shared `arcade` network, no published game port, no volumes.

- `Caddyfile.example`: listens on plain HTTP `:80` (Cloudflare does HTTPS), `redir /best-image-ko /best-image-ko/`, `handle_path /best-image-ko/*` → `reverse_proxy best-image-ko:3000` with `X-Forwarded-Prefix /best-image-ko`. More games = another `handle_path` block. WebSockets proxy automatically.

- Cloudflare tunnel: public hostname (e.g. `games.yourdomain.com`) → `http://<nas-ip>:8080`.

- The QR/join URL comes from `PUBLIC_URL` (e.g. `https://games.yourdomain.com/best-image-ko`) or, if unset, from the request host plus `X-Forwarded-Prefix`.

- Env vars: `PORT`, `PUBLIC_URL`, `ROOM_CODE`, `HIDE_JOIN_INFO=1`.

- Local dev: `npm install && npm start`, then open `http://localhost:3000/host` and `http://localhost:3000` in a few browser tabs.

 

---

 

## 3. Image cropper (used for avatars and meme uploads)

 

One component is used everywhere. The output is **always a square** 512×512 JPEG.

 

- The cropper shows a square frame. After the player picks a file, the image appears inside it.

- **Drag** to pan; use the **zoom slider** to scale. Pinch-zoom is a nice-to-have, and the slider is enough.

- Zoom goes from "fill the square" (cropped) down to "fit the whole image" (nothing cut off). Any part of the square the image doesn't cover is **white**.

- Two quick buttons: **[Fill square]** (the default) and **[Fit whole image]**.

- Export: `<canvas>` → JPEG at about 0.85 quality, 512×512.

 

Re-encoding on the phone also:

- keeps uploads tiny, which helps remote players on cellular;

- strips EXIF metadata, including **GPS location**. That matters because the site is public.

 

Avatars use the same cropper. Their thumbnail is shown smaller.

 

**Large photos:** 48 MP phone photos are first downscaled to a 2048px working copy. iOS Safari can crash on huge canvases.

 

**Orientation:** the image is loaded with `createImageBitmap` so phone EXIF rotation is applied correctly.

 

---

 

## 4. Visual style

 

Minimal and modern (changed from the original "old HTML website" idea):

- Light neutral background, system sans-serif font, white rounded cards with thin borders, near-black buttons, one green accent for "your vote" and the winner. Blue (A) and orange (B) are used on the wheel only.

- Spacing matters: generous margins, consistent padding, a centered content column, and big tap targets on phones (at least ~46px).

- The main screen is built for **1920×1080 without scrolling**, with large text and images. Stream compression blurs small text, so nothing important is under ~24px.

- **Player grid** on the main screen: big square avatars with names below, up to 16 players (about 8 per row on 1080p).

- **CSS animations:** screens fade up on phase change; each matchup image, player tile and champion image gets a **random entrance** (slide from a side, drop, zoom, spin or flip) once per match; the winner scales up and the loser fades back; the tally and `SPEED BONUS!` pop in. `prefers-reduced-motion` turns them off. A key-based helper (`anim.js`) stops re-renders from replaying entrances.

 

---

 

## 5. Milestones

 

1. **Skeleton:** `package.json`, Express + Socket.IO, main and phone pages that connect and show the current phase.

2. **Lobby + VIP:** room code, join, name, ready, reconnect via localStorage, VIP assignment and handoff, player table, QR code and join URL.

3. **Cropper:** the square crop component, hooked up to avatar upload.

4. **Submit phase:** 3 slots per player, remove/replace, Done, total image counter on the main screen.

5. **Tournament:**

   - bracket with byes;

   - votes can be changed (newest vote time counts), timed on the server;

   - Reveal/Next flow;

   - anonymous voting, with owners revealed on the result.

6. **Tiebreaker wheel:**

   - weight math in `game.js`, covered by unit tests;

   - the wheel on the main screen: equal slices, then `SPEED BONUS!` and resized slices, then the spin.

7. **Champion + replay:** winner screen, Play again and New game.

8. **Docker + README:** Dockerfile, compose file, Cloudflare tunnel notes.

9. **Playtest:** a few browser tabs plus 2–3 real phones, one of them on cellular through the tunnel.

 

---

 

## 6. Decisions

 

### 6.1 Confirmed by you

| Topic | Decision |

|---|---|

| Network | Players can be remote. The main screen may be streamed. Hosted on the NAS via Docker and the Cloudflare tunnel |

| Control | One player's phone is the VIP and controls the game |

| Own-image voting | Allowed |

| Anonymity | Images are anonymous during voting; submitters are revealed on each result and on the champion screen |

| Captions | None for now |

| Ties | Speed-weighted wheel (§1.5): equal slices first, then `SPEED BONUS!`, fastest voter's slice is 2× the slowest's |

| Blank space | White |

| Timers | None. The VIP presses Next |

 

### 6.2 Remaining assumptions (I'll go with these unless you say otherwise)

| # | Topic | Assumption |

|---|---|---|

| A1 | Changing votes | **Votes can be changed**, and the new vote takes the new time (decided by you). |

| A2 | Speed scale | Linear by **response time**, not finish position. A voter who is much slower than everyone else ends up near 1×, while the rest cluster near 2×. Switching to finish position (1st, 2nd, …) is a one-line change if you prefer it. |

| A3 | Who is VIP | The first player to join. The VIP can hand it to someone else with `giveVip`. If the VIP disconnects for more than 15s, VIP passes automatically to the next connected player. |

| A4 | Joining mid-game | New players can join during the submit phase. After the tournament starts they can join as **voters only**. |

| A5 | Vote count | `5 / 7` counts **connected** players, so a dropped friend doesn't look like they're holding things up. |

| A6 | Leaving | A player who leaves or is kicked keeps their images in the bracket. |

| A7 | Player limits | Minimum 2 players and 2 images. There's no hard maximum; around 12 works well. |

| A8 | GIFs | Become still images (first frame) because they go through the canvas cropper. |

| A9 | History | Nothing is saved. A restart or New game clears everything. |

| A10 | Main screens | More than one `/host` can be open at once (e.g. TV + streaming PC). They're all read-only views of the same state. |

| A11 | VIP sees results? | No. The VIP's phone shows only the control button, the same as other phones. |

 

---

 

## 7. Things to watch out for

 

**Public internet + streaming**

- **Strangers joining.** The site is on a public URL, and if you stream publicly the main screen shows the join info.

  - A random **4-letter room code**, made when the server starts, is required to join. The QR link has it built in (`/?code=ABCD`).

  - The VIP can **Kick**.

  - The room code stays the same for the life of the server (set `ROOM_CODE` for a fixed one). New game keeps the players and clears images.

  - If you stream publicly (e.g. Twitch rather than Discord), set `HIDE_JOIN_INFO=1` so the main screen doesn't show the code, and share the link in your group chat instead.

- **Stream delay (2–10s).**

  - Phones load the match images directly from the server, so remote players vote at the same moment as local ones. The speed bonus stays fair whatever the stream delay is.

  - Phones never show results, so nothing is spoiled ahead of the stream.

  - The VIP should press Next based on what the stream shows, ideally while watching the same stream as remote friends.

- **Upload abuse.**

  - The server caps upload size (Socket.IO `maxHttpBufferSize` around 2 MB) and accepts only JPEGs.

  - It checks the file's first bytes are really a JPEG, not just the file name or type.

  - Max 3 images per player, plus 1 avatar.

- **No logins.** Anyone with the code who knows a player's ID could act as them, which is acceptable for friends. Reconnecting needs the random `token` stored in localStorage, so it's not trivial.

 

**Phones and connections**

- **Sleep / refresh / switching Wi-Fi to cellular** drops the connection. The phone remembers who the player is in localStorage, so it reconnects automatically and gets everything back: name, avatar, uploads and votes.

- **iPhone HEIC photos:** Safari converts them to JPEG when a file is picked, so this should be fine. Test one iPhone early.

- **Huge photos:** handled by downscaling before cropping (§3).

- **Privacy:** re-encoding strips GPS/EXIF data (§3).

 

**Hosting**

- **Container restart = game lost.** This is accepted. Don't redeploy mid-game, and `restart: unless-stopped` brings it back for the next game.

- **Cloudflare:**

  - WebSockets are on by default for tunnels. If anything blocks them, Socket.IO falls back to polling automatically.

  - Idle connections are kept alive by Socket.IO's 25s ping.

  - Image URLs are unique per upload, so Cloudflare caching them is harmless.

- **NAS resources:** trivial. Under 100 MB RAM even with ~40 images.

 

**Game feel**

- **Length:** N images means N−1 matches. 8 players × 3 images = 23 matches. With no timer, pace depends on the VIP, roughly 10–15 minutes.

- **Byes:** some random images skip round 1. This is normal for knockouts.

- **Same-player matchups** are avoided in round 1. In later rounds they can still happen, and that's fine.

 

---

 

## 8. Optional later ideas (not in v1)

 

- An **images per player** setting (1–3) in the VIP lobby, to keep big games short.

- A plain text **bracket view** between rounds.

- **"UNANIMOUS" / "UPSET!"** text callouts on results.

- **Final stats:** most total votes, fastest voter, whose images went furthest.

- **Download champion image** button.

 

---

 

## 9. As built (v1) — notes for a remake

 

**Differences from the original plan**

- Style is minimal/modern with animations, not "old HTML".

- Votes **can be changed**; the newest vote's server time is used for the tiebreaker.

- Lobby/submit use an **avatar grid** (16 players), not tables.

- Hosted behind **Caddy under a sub-path**; all client URLs are relative.

- **New game** keeps the room code, players and avatars and clears meme images; **Play again** returns to SUBMIT with fresh images.

- Kick in lobby/submit deletes the player and their images; kick during the tournament only marks them gone (their images stay in the bracket, they can't vote).

- Bracket: pads to a power of two with random byes in round 1, then every round is full. Round 1 tries 50 shuffles to avoid same-owner pairs.

- Tie wheel: if all voter times are equal (or nobody voted) the wheel skips the "speed bonus" resize and just spins.

 

**Design details worth keeping**

- `game.js` is pure logic with no I/O (injectable `rng` and `now`), which makes it easy to test (`npm test`).

- Phone snapshots never include results or owners during voting; only the main screen gets results and the wheel data. The server chooses the winning slice before the animation.

- Entrance animations are keyed (`anim.js`) so state updates don't replay them; the main screen updates the vote count in place.

 

**Known issues / not verified**

- **Never run end to end:** the server could not be started in the build environment. Unit tests pass and all scripts parse, but the browser pages, cropper, wheel, QR code, Docker and Caddy setups are untested. Run `node smoke.js` with the server up and do a phone playtest first.

- **Three `/img/` paths in `public/host.js`** (champion image, result-screen images, second voting image) are still absolute. Under a `/best-image-ko/` prefix they must be `img/...`: replace `src="/img/` with `src="img/` in that file.

- The phone player list and VIP "Manage players" list still use tables (only the main screen got the grid).