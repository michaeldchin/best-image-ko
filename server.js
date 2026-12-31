// Express + Socket.IO wiring. All game rules live in game.js; this file owns
// sockets, rooms (one Game per room code), auth (room code / VIP checks),
// image storage and HTTP routes.

import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import QRCode from 'qrcode';

import { Game, IMAGES_PER_PLAYER, cleanName, makeRoomCode } from './game.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const PORT = Number(process.env.PORT) || 3000;
// Optional: the first lobby opened on a fresh server gets this code.
const FIRST_ROOM_CODE = String(process.env.ROOM_CODE || '')
  .trim()
  .toUpperCase()
  .slice(0, 8);
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').trim();
const HIDE_JOIN_INFO = process.env.HIDE_JOIN_INFO === '1';
const VIP_GRACE_MS = 15_000;
const ROOM_IDLE_MS = 5 * 60 * 1000;
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;

/**
 * Every lobby is its own room, keyed by its room code. A room is created when a
 * main screen opens a lobby, and dropped a few minutes after the last screen
 * and phone leave it.
 */
/** roomCode -> room */
const rooms = new Map();

/** imgId -> JPEG Buffer, for every room (looked up by /img/:id) */
const images = new Map();

function createRoom() {
  let code = null;
  if (FIRST_ROOM_CODE && !rooms.has(FIRST_ROOM_CODE)) {
    code = FIRST_ROOM_CODE;
  } else {
    do {
      code = makeRoomCode();
    } while (rooms.has(code));
  }
  const room = {
    code,
    game: new Game({ roomCode: code }),
    sockets: new Set(),
    imageIds: new Set(),
    idleTimer: null,
    vipTimer: null,
  };
  rooms.set(code, room);
  return room;
}

function dropRoom(room) {
  clearTimeout(room.idleTimer);
  clearTimeout(room.vipTimer);
  for (const id of room.imageIds) images.delete(id);
  room.imageIds.clear();
  rooms.delete(room.code);
}

function storeImage(room, buf) {
  const id = randomBytes(9).toString('base64url');
  images.set(id, buf);
  room.imageIds.add(id);
  return id;
}

function purgeImages(room) {
  const keep = new Set(Object.keys(room.game.images));
  for (const p of Object.values(room.game.players)) if (p.avatarImgId) keep.add(p.avatarImgId);
  for (const id of [...room.imageIds]) {
    if (!keep.has(id)) {
      images.delete(id);
      room.imageIds.delete(id);
    }
  }
}

// ─────────────────────────────── HTTP ───────────────────────────────

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2 * 1024 * 1024 });

function baseUrlFor(headers) {
  let base;
  if (PUBLIC_URL) {
    base = PUBLIC_URL;
  } else {
    const prefix = String(headers['x-forwarded-prefix'] || '').replace(/\/+$/, '');
    const proto = String(headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
    const host = headers['x-forwarded-host'] || headers.host || `localhost:${PORT}`;
    base = `${proto}://${host}${prefix}`;
  }
  return base.replace(/\/+$/, '');
}

function joinUrlFor(headers, code) {
  return `${baseUrlFor(headers)}/?code=${encodeURIComponent(code)}`;
}

const qrCache = new Map();
async function qrFor(url) {
  if (qrCache.has(url)) return qrCache.get(url);
  const svg = await QRCode.toString(url, {
    type: 'svg',
    margin: 1,
    width: 512,
    errorCorrectionLevel: 'M',
    color: { dark: '#141414', light: '#ffffff' },
  });
  if (qrCache.size > 16) qrCache.delete(qrCache.keys().next().value);
  qrCache.set(url, svg);
  return svg;
}

app.get('/', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'play.html')));
app.get('/host', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'host.html')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size });
});

app.get('/qr.svg', async (req, res) => {
  const code = String(req.query.code || '').trim().toUpperCase();
  if (!code || !rooms.has(code)) return res.status(404).end();
  try {
    const svg = await qrFor(joinUrlFor(req.headers, code));
    res.set('Content-Type', 'image/svg+xml; charset=utf-8');
    res.set('Cache-Control', 'no-cache');
    res.send(svg);
  } catch (err) {
    console.error('qr failed', err);
    res.status(500).end();
  }
});

app.get('/img/:id', (req, res) => {
  const buf = images.get(req.params.id);
  if (!buf) return res.status(404).end();
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(buf);
});

app.use(express.static(PUBLIC_DIR, { index: false, extensions: [] }));

// ─────────────────────────────── sockets ───────────────────────────────

/** playerId -> Set<socketId> (player ids are random and globally unique) */
const playerSockets = new Map();

function hostState(room, headers) {
  return {
    ...room.game.hostSnapshot(),
    hideJoinInfo: HIDE_JOIN_INFO,
    joinUrl: joinUrlFor(headers, room.code),
  };
}

/** Put a socket into a room (both main screens and phones use this). */
function attachSocket(socket, room) {
  socket.data.room = room.code;
  room.sockets.add(socket.id);
  clearTimeout(room.idleTimer);
  room.idleTimer = null;
}

function detachFromRoom(socket) {
  const code = socket.data.room;
  socket.data.room = null;
  if (!code) return;
  const room = rooms.get(code);
  if (!room) return;
  room.sockets.delete(socket.id);
  if (room.sockets.size === 0) {
    clearTimeout(room.idleTimer);
    room.idleTimer = setTimeout(() => dropRoom(room), ROOM_IDLE_MS);
    if (typeof room.idleTimer.unref === 'function') room.idleTimer.unref();
  }
}

function attachSocketToPlayer(socket, room, playerId) {
  if (socket.data.playerId && socket.data.playerId !== playerId) detachFromPlayer(socket);
  if (socket.data.room !== room.code) detachFromRoom(socket);
  socket.data.host = false;
  socket.data.playerId = playerId;
  attachSocket(socket, room);
  if (!playerSockets.has(playerId)) playerSockets.set(playerId, new Set());
  playerSockets.get(playerId).add(socket.id);
  const player = room.game.players[playerId];
  if (player) player.connected = true;
}

function detachFromPlayer(socket) {
  const playerId = socket.data.playerId;
  socket.data.playerId = null;
  if (!playerId) return;
  const set = playerSockets.get(playerId);
  if (!set) return;
  set.delete(socket.id);
  if (set.size > 0) return;
  playerSockets.delete(playerId);
  const room = rooms.get(socket.data.room);
  if (!room) return;
  room.game.setConnected(playerId, false);
  scheduleVipCheck(room);
}

/** If the VIP stays disconnected, hand control to the next connected player. */
function scheduleVipCheck(room) {
  clearTimeout(room.vipTimer);
  const vip = room.game.players[room.game.vipId];
  if (!vip || !room.game.isActive(vip) || vip.connected) return;
  room.vipTimer = setTimeout(() => {
    if (room.game.passVipIfDisconnected()) broadcast(room);
  }, VIP_GRACE_MS);
  if (typeof room.vipTimer.unref === 'function') room.vipTimer.unref();
}

function broadcast(room) {
  for (const socketId of room.sockets) {
    const socket = io.sockets.sockets.get(socketId);
    if (!socket) continue;

    if (socket.data.host) {
      socket.emit('state', hostState(room, socket.handshake.headers));
      continue;
    }

    const playerId = socket.data.playerId;
    if (!playerId) continue;
    const player = room.game.players[playerId];
    if (!player || player.kicked) {
      socket.emit('state', { removed: true });
      continue;
    }
    socket.emit('state', room.game.playerSnapshot(playerId));
  }
}

const reply = (ack, payload) => {
  if (typeof ack === 'function') ack(payload);
};

function withPlayer(socket, fn) {
  const room = rooms.get(socket.data.room);
  const playerId = socket.data.playerId;
  if (!room || !playerId) return;
  const player = room.game.players[playerId];
  if (!player || player.kicked) return;
  fn(room, player);
}

function withVip(socket, fn) {
  withPlayer(socket, (room, player) => {
    if (room.game.vipId !== player.id) return;
    fn(room, player);
  });
}

function asBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

function isJpeg(buf) {
  return buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

io.on('connection', (socket) => {
  socket.data.host = false;
  socket.data.playerId = null;
  socket.data.room = null;

  /**
   * A main screen asks for a room: with a code it re-attaches to a running
   * lobby (a refresh, or a second screen), without one it opens a new lobby.
   */
  socket.on('hostHello', (payload, ack) => {
    const wanted = String(payload?.code || '').trim().toUpperCase();
    let room = null;
    let created = false;

    if (wanted) {
      room = rooms.get(wanted) || null;
      if (!room) return reply(ack, { ok: false, error: 'That lobby is no longer running.' });
    } else {
      room = createRoom();
      created = true;
    }

    detachFromPlayer(socket);
    if (socket.data.room !== room.code) detachFromRoom(socket);
    socket.data.host = true;
    attachSocket(socket, room);

    reply(ack, { ok: true, code: room.code, created });
    socket.emit('state', hostState(room, socket.handshake.headers));
  });

  socket.on('join', (payload, ack) => {
    const { code, name, playerId, token } = payload || {};
    const room = rooms.get(String(code ?? '').trim().toUpperCase());
    if (!room) {
      return reply(ack, { ok: false, error: 'That room code is not right.' });
    }

    let player = null;
    if (playerId && token) player = room.game.rejoin(playerId, token);
    if (!player) {
      if (!cleanName(name)) return reply(ack, { ok: false, error: 'Enter a name first.' });
      player = room.game.addPlayer(name);
    }

    attachSocketToPlayer(socket, room, player.id);
    reply(ack, { ok: true, playerId: player.id, token: player.token, name: player.name });
    broadcast(room);
  });

  socket.on('setName', (payload, ack) => {
    withPlayer(socket, (room, player) => {
      const ok = room.game.setName(player.id, payload?.name);
      reply(ack, { ok });
      if (ok) broadcast(room);
    });
  });

  socket.on('setReady', (payload, ack) => {
    withPlayer(socket, (room, player) => {
      const ok = room.game.setReady(player.id, payload?.ready);
      reply(ack, { ok });
      if (ok) broadcast(room);
    });
  });

  socket.on('setDone', (payload, ack) => {
    withPlayer(socket, (room, player) => {
      const ok = room.game.setDone(player.id, payload?.done);
      reply(ack, { ok });
      if (ok) broadcast(room);
    });
  });

  socket.on('vote', (payload, ack) => {
    withPlayer(socket, (room, player) => {
      const ok = room.game.vote(player.id, payload?.side);
      reply(ack, { ok });
      if (ok) broadcast(room);
    });
  });

  socket.on('addMeme', (data, ack) => {
    withPlayer(socket, (room, player) => {
      if (room.game.phase !== 'submit') return reply(ack, { ok: false, error: 'Uploads are closed.' });
      if (room.game.memeCountOf(player.id) >= IMAGES_PER_PLAYER) {
        return reply(ack, { ok: false, error: `You already have ${IMAGES_PER_PLAYER} images.` });
      }
      const buf = asBuffer(data);
      if (!buf || buf.length === 0) return reply(ack, { ok: false, error: 'Upload failed.' });
      if (buf.length > MAX_IMAGE_BYTES) return reply(ack, { ok: false, error: 'That image is too big.' });
      if (!isJpeg(buf)) return reply(ack, { ok: false, error: 'Only JPEG images are accepted.' });
      const imgId = storeImage(room, buf);
      if (!room.game.addMeme(player.id, imgId)) {
        images.delete(imgId);
        room.imageIds.delete(imgId);
        return reply(ack, { ok: false, error: 'Could not add that image.' });
      }
      reply(ack, { ok: true, imgId });
      broadcast(room);
    });
  });

  socket.on('removeMeme', (payload, ack) => {
    withPlayer(socket, (room, player) => {
      const ok = room.game.removeMeme(player.id, payload?.imgId);
      reply(ack, { ok });
      if (ok) {
        purgeImages(room);
        broadcast(room);
      }
    });
  });

  socket.on('setAvatar', (data, ack) => {
    withPlayer(socket, (room, player) => {
      if (room.game.phase !== 'lobby' && room.game.phase !== 'submit') {
        return reply(ack, { ok: false, error: 'Too late to change your photo.' });
      }
      const buf = asBuffer(data);
      if (!buf || !isJpeg(buf)) return reply(ack, { ok: false, error: 'Only JPEG images are accepted.' });
      if (buf.length > MAX_IMAGE_BYTES) return reply(ack, { ok: false, error: 'That image is too big.' });
      const imgId = storeImage(room, buf);
      room.game.setAvatar(player.id, imgId);
      purgeImages(room);
      reply(ack, { ok: true, imgId });
      broadcast(room);
    });
  });

  // VIP-only controls
  socket.on('start', (_payload, ack) => {
    withVip(socket, (room) => {
      const ok = room.game.start();
      reply(ack, { ok });
      if (ok) broadcast(room);
    });
  });

  socket.on('startTournament', (_payload, ack) => {
    withVip(socket, (room) => {
      const ok = room.game.startTournament();
      reply(ack, { ok });
      if (ok) broadcast(room);
    });
  });

  socket.on('next', (_payload, ack) => {
    withVip(socket, (room) => {
      let ok = false;
      if (room.game.phase === 'tournament' && room.game.bracket) {
        ok = room.game.bracket.matchState === 'voting' ? room.game.reveal() : room.game.next();
      }
      reply(ack, { ok });
      if (ok) broadcast(room);
    });
  });

  socket.on('playAgain', (_payload, ack) => {
    withVip(socket, (room) => {
      const ok = room.game.playAgain();
      reply(ack, { ok });
      if (ok) {
        purgeImages(room);
        broadcast(room);
      }
    });
  });

  socket.on('newGame', (_payload, ack) => {
    withVip(socket, (room) => {
      const ok = room.game.newGame();
      reply(ack, { ok });
      if (ok) {
        purgeImages(room);
        broadcast(room);
      }
    });
  });

  socket.on('kick', (payload, ack) => {
    withVip(socket, (room) => {
      const ok = room.game.kick(String(payload?.playerId || ''));
      reply(ack, { ok });
      if (ok) {
        purgeImages(room);
        broadcast(room);
      }
    });
  });

  socket.on('giveVip', (payload, ack) => {
    withVip(socket, (room) => {
      const ok = room.game.giveVip(String(payload?.playerId || ''));
      reply(ack, { ok });
      if (ok) broadcast(room);
    });
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.room);
    detachFromPlayer(socket);
    detachFromRoom(socket);
    if (room) broadcast(room);
  });
});

// ─────────────────────────────── boot ───────────────────────────────

server.listen(PORT, () => {
  const base = (PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
  console.log(`Best Image is up on port ${PORT}`);
  console.log(`  Main screen : ${base}/host  (each open page opens its own lobby)`);
  console.log(`  Phones      : ${base}/?code=ABCD  (the code is shown on the main screen)`);
  if (HIDE_JOIN_INFO) console.log('  Join info is hidden on the main screen (HIDE_JOIN_INFO=1)');
});

function shutdown() {
  for (const room of rooms.values()) {
    clearTimeout(room.idleTimer);
    clearTimeout(room.vipTimer);
  }
  io.close(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
