// Scripted 3-player game against a running server.
//   npm start            (in one terminal)
//   node smoke.js        (in another)
// Env: BASE_URL (default http://localhost:3000)

import { io } from 'socket.io-client';

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');

// 1×1 grey JPEG — the server only checks the magic bytes.
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==',
  'base64',
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...args) => console.log(...args);

async function waitUntil(get, pred, label, timeout = 10000) {
  const started = Date.now();
  for (;;) {
    let value;
    try {
      value = get();
    } catch {
      value = null;
    }
    if (value != null && pred(value)) return value;
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${label}`);
    await sleep(25);
  }
}

function makeClient(name) {
  const socket = io(BASE, { transports: ['websocket'], forceNew: true });
  const client = {
    name,
    socket,
    latest: null,
    emit(event, payload) {
      return new Promise((resolve) => {
        socket.emit(event, payload, (res) => resolve(res || { ok: false }));
      });
    },
  };
  socket.on('state', (s) => {
    client.latest = s;
  });
  return client;
}

async function connect(client) {
  if (!client.socket.connected) await new Promise((r) => client.socket.once('connect', r));
  return client;
}

/** Two lobbies at once: separate codes, separate players, and a second
 *  screen can attach to an existing lobby. */
async function multiRoomCheck() {
  log('multi-room check');
  const clients = [];
  const open = async (name) => {
    const c = await connect(makeClient(name));
    clients.push(c);
    return c;
  };

  const hostA = await open('hostA');
  const hostB = await open('hostB');
  hostA.socket.emit('hostHello', { code: '' });
  hostB.socket.emit('hostHello', { code: '' });
  const a = await waitUntil(() => hostA.latest?.roomCode, () => true, 'room A');
  const b = await waitUntil(() => hostB.latest?.roomCode, () => true, 'room B');
  if (a === b) throw new Error('two lobbies were given the same room code');
  log(`  open lobbies: ${a} and ${b}`);

  const pa = await open('pA');
  const pb = await open('pB');
  const ja = await pa.emit('join', { code: a, name: 'AnnA' });
  const jb = await pb.emit('join', { code: b, name: 'BobB' });
  if (!ja.ok || !jb.ok) throw new Error('could not join one of the two lobbies');

  await waitUntil(
    () => hostA.latest,
    (s) => s.players.length === 1 && s.players[0].name === 'AnnA',
    'lobby A to contain only its own player',
  );
  await waitUntil(
    () => hostB.latest,
    (s) => s.players.length === 1 && s.players[0].name === 'BobB',
    'lobby B to contain only its own player',
  );

  const hostA2 = await open('hostA2');
  const attached = await new Promise((resolve) => hostA2.socket.emit('hostHello', { code: a }, resolve));
  if (!attached?.ok || attached.code !== a) throw new Error('a second screen could not attach to lobby A');
  await waitUntil(() => hostA2.latest, (s) => s.roomCode === a && s.players.length === 1, 'second screen on lobby A');

  const pbad = await open('pbad');
  const bad = await pbad.emit('join', { code: 'ZZZZ', name: 'Nope' });
  if (bad.ok) throw new Error('joining a bogus room code should fail');

  for (const c of clients) c.socket.close();
  await sleep(200);
  log('  ✓ isolated, re-attachable, rejects bad codes');
}

async function main() {
  log(`→ ${BASE}`);

  await multiRoomCheck();

  const host = makeClient('host');
  await connect(host);
  const opened = await new Promise((resolve) => host.socket.emit('hostHello', { code: '' }, resolve));
  if (!opened?.ok) throw new Error('could not open a lobby: ' + opened?.error);
  const roomCode = await waitUntil(
    () => host.latest?.roomCode,
    () => true,
    'host snapshot with a room code',
  );
  log('  room code', roomCode);

  const players = [];
  for (const name of ['Ann', 'Bob', 'Cid', 'Dan']) {
    const c = await connect(makeClient(name));
    const res = await c.emit('join', { code: roomCode, name });
    if (!res.ok) throw new Error(`join failed for ${name}: ${res.error}`);
    c.playerId = res.playerId;
    players.push(c);
    log(`  joined ${name}`);
  }

  const vip = players[0];
  await waitUntil(() => vip.latest, (s) => s.you?.isVip, 'first player to be VIP');
  log('  VIP is', vip.name);

  // lobby: avatar + ready
  for (const p of players) {
    const a = await p.emit('setAvatar', TINY_JPEG);
    if (!a.ok) throw new Error('avatar failed: ' + a.error);
    const r = await p.emit('setReady', { ready: true });
    if (!r.ok) throw new Error('ready failed');
  }
  await vip.emit('start', {});
  await waitUntil(() => vip.latest, (s) => s.phase === 'submit', 'submit phase');
  log('  phase: submit');

  // submit: 2 images each for the first three players (6 total → 2 byes in
  // round 1), the fourth player just votes.
  for (const [i, p] of players.entries()) {
    if (i < 3) {
      for (let j = 0; j < 2; j++) {
        const res = await p.emit('addMeme', TINY_JPEG);
        if (!res.ok) throw new Error('addMeme failed: ' + res.error);
      }
    }
    await p.emit('setDone', { done: true });
  }
  await waitUntil(() => host.latest, (s) => s.imageCount === 6, '6 images');

  await vip.emit('startTournament', {});
  await waitUntil(() => vip.latest, (s) => s.phase === 'tournament', 'tournament phase');
  log('  phase: tournament');

  let matches = 0;
  let guard = 0;
  while (guard++ < 100) {
    const st = await waitUntil(
      () => vip.latest,
      (s) => s.phase === 'champion' || (s.phase === 'tournament' && s.match && s.match.matchState === 'voting'),
      'a voting match',
    );
    if (st.phase === 'champion') break;

    const m = st.match;
    log(`  round ${m.round} match ${m.matchIndex + 1}/${m.matchCount}`);

    // alternate: an even match is a 2–2 tie (exercises the wheel), an odd one
    // is a sweep.
    const tie = matches % 2 === 0;
    for (const [i, p] of players.entries()) {
      const side = tie ? (i % 2 === 0 ? 'a' : 'b') : 'a';
      const res = await p.emit('vote', { side });
      if (!res.ok) throw new Error('vote failed');
    }
    await waitUntil(
      () => host.latest,
      (s) => s.phase === 'tournament' && s.match?.matchState === 'voting' && s.match.votesCount >= players.length,
      'all votes counted',
    );

    // reveal
    await vip.emit('next', {});
    const result = await waitUntil(
      () => host.latest,
      (s) => s.phase === 'champion' || s.match?.matchState === 'result',
      'result state',
    );
    if (result.phase === 'tournament') {
      const r = result.match;
      const note = r.tiebreak
        ? ` (tie → wheel: ${r.tiebreak.slices.length} slices, lands on ${r.tiebreak.landing}, speedBonus ${r.tiebreak.speedBonus})`
        : '';
      log(`    ${r.score.a}–${r.score.b}${note}`);
    }
    matches++;

    // next
    await vip.emit('next', {});
    await sleep(30);
  }

  const end = await waitUntil(() => host.latest, (s) => s.phase === 'champion', 'champion', 5000);
  log('  phase: champion');
  log(`  matches played: ${matches}`);
  log(`  winner: ${end.champion.name}`);
  for (const step of end.champion.path) {
    log(`    beat ${step.opponentName} ${step.won}–${step.lost}${step.tiebreak ? ' (tiebreak)' : ''}`);
  }

  // back to the lobby
  await vip.emit('playAgain', {});
  await waitUntil(() => vip.latest, (s) => s.phase === 'submit', 'play again → submit');
  await vip.emit('newGame', {});
  await waitUntil(() => vip.latest, (s) => s.phase === 'lobby', 'new game → lobby');
  log('  play again + new game ok');

  for (const p of players) p.socket.close();
  host.socket.close();
  log('✓ smoke test passed');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('✗ smoke test failed:', err.message);
    process.exit(1);
  });
