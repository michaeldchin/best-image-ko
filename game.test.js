import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, buildBracket, computeTiebreak } from './game.js';

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGame(opts = {}) {
  let clock = 1000;
  const game = new Game({ roomCode: 'TEST', rng: seeded(opts.seed ?? 7), now: () => clock, ...opts });
  game.setClock = (ms) => {
    clock = ms;
  };
  game.tickClock = (ms) => {
    clock += ms;
  };
  return game;
}

test('buildBracket pads with byes to a power of two', () => {
  const ids = ['i1', 'i2', 'i3', 'i4', 'i5', 'i6'];
  const bracket = buildBracket(ids, (id) => ({ i1: 'p1', i2: 'p1', i3: 'p2', i4: 'p2', i5: 'p3', i6: 'p3' }[id]), seeded(1));
  const round1 = bracket.rounds[0];
  assert.equal(round1.length, 4);
  const byes = round1.filter((m) => m.b === null);
  assert.equal(byes.length, 2);
  for (const m of byes) assert.equal(m.winner, m.a);
  const real = round1.filter((m) => m.b !== null);
  assert.equal(real.length, 2);
  const seen = new Set();
  for (const m of round1) {
    if (m.b === null) seen.add(m.a);
    else {
      seen.add(m.a);
      seen.add(m.b);
    }
  }
  assert.equal(seen.size, 6);
});

test('buildBracket keeps a power-of-two field free of byes', () => {
  const ids = ['i1', 'i2', 'i3', 'i4'];
  const bracket = buildBracket(ids, () => 'p1', seeded(2));
  assert.equal(bracket.rounds[0].length, 2);
  assert.equal(bracket.rounds[0].filter((m) => m.b === null).length, 0);
});

test('buildBracket avoids same-player pairings in round 1 when it can', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const owner = { a: 'p1', b: 'p1', c: 'p2', d: 'p2' };
  for (let seed = 0; seed < 20; seed++) {
    const bracket = buildBracket(ids, (id) => owner[id], seeded(seed));
    for (const m of bracket.rounds[0]) assert.notEqual(owner[m.a], owner[m.b]);
  }
});

test('same-player pairing is allowed when unavoidable', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const owner = { a: 'p1', b: 'p1', c: 'p1', d: 'p1' };
  const bracket = buildBracket(ids, (id) => owner[id], seeded(3));
  assert.equal(bracket.rounds[0].length, 2);
});

test('tiebreak weights: fastest is 2.0, slowest is 1.0, linear in between', () => {
  const votes = {
    p1: { side: 'a', ms: 1000 },
    p2: { side: 'b', ms: 2000 },
    p3: { side: 'a', ms: 3000 },
  };
  const players = { p1: { name: 'Ann' }, p2: { name: 'Bob' }, p3: { name: 'Cid' } };
  const tb = computeTiebreak(votes, players, () => 0.5);
  assert.equal(tb.speedBonus, true);
  assert.deepEqual(
    tb.slices.map((s) => s.weight),
    [2, 1.5, 1],
  );
  assert.equal(tb.slices[0].name, 'Ann');
  assert.equal(tb.slices.length, 3);
  assert.ok(tb.landing >= 0 && tb.landing < 3);
  assert.equal(tb.winnerSide, tb.slices[tb.landing].side);
});

test('tiebreak: identical times mean equal weights and no speed bonus', () => {
  const votes = { p1: { side: 'a', ms: 500 }, p2: { side: 'b', ms: 500 } };
  const tb = computeTiebreak(votes, { p1: { name: 'A' }, p2: { name: 'B' } }, seeded(4));
  assert.equal(tb.speedBonus, false);
  assert.deepEqual(
    tb.slices.map((s) => s.weight),
    [1, 1],
  );
});

test('tiebreak: 0-0 gives a two-slice A/B wheel with no speed bonus', () => {
  const tb = computeTiebreak({}, {}, seeded(5));
  assert.equal(tb.slices.length, 2);
  assert.deepEqual(tb.slices.map((s) => s.side), ['a', 'b']);
  assert.equal(tb.speedBonus, false);
  assert.equal(tb.winnerSide, tb.slices[tb.landing].side);
});

test('tiebreak: weighted draw follows the weights', () => {
  const votes = { fast: { side: 'a', ms: 0 }, slow: { side: 'b', ms: 1000 } };
  const players = { fast: { name: 'F' }, slow: { name: 'S' } };
  let aWins = 0;
  const N = 2000;
  const rng = seeded(11);
  for (let i = 0; i < N; i++) {
    if (computeTiebreak(votes, players, rng).winnerSide === 'a') aWins++;
  }
  // Weights are 2 and 1 → A should win about two thirds of the time.
  assert.ok(aWins > N * 0.6 && aWins < N * 0.73, `A won ${aWins}/${N}`);
});

test('changed vote uses the new time', () => {
  const game = makeGame();
  const [p1, p2] = [game.addPlayer('Ann'), game.addPlayer('Bob')];
  game.start();
  game.addMeme(p1.id, 'img1');
  game.addMeme(p2.id, 'img2');
  game.startTournament();

  const match = game.currentMatch();
  game.tickClock(0);
  game.vote(p1.id, 'a');
  game.tickClock(500);
  game.vote(p1.id, 'b');
  assert.equal(match.votes[p1.id].side, 'b');
  assert.equal(match.votes[p1.id].ms, 500);
});

test('phase machine: a whole 6-image tournament ends in a champion', () => {
  const game = makeGame({ seed: 42 });
  const players = [game.addPlayer('Ann'), game.addPlayer('Bob'), game.addPlayer('Cid')];
  assert.equal(game.start(), true);
  assert.equal(game.phase, 'submit');

  let n = 0;
  for (const p of players) {
    for (let i = 0; i < 2; i++) assert.equal(game.addMeme(p.id, `img${++n}`), true);
  }
  assert.equal(game.addMeme(players[0].id, `img${++n}`), true, 'a third image fits');
  assert.equal(game.addMeme(players[0].id, `img${++n}`), true, 'and a fourth — no cap');
  let matches = 0;
  assert.equal(game.startTournament(), true);
  assert.equal(game.phase, 'tournament');

  let guard = 0;
  while (game.phase === 'tournament' && guard++ < 200) {
    const m = game.currentMatch();
    assert.ok(m, 'there is always a current match');
    assert.equal(m.b !== null, true, 'byes are never shown');
    assert.equal(game.bracket.matchState, 'voting');
    // make it interesting: alternate sides, everyone votes
    players.forEach((p, i) => {
      game.tickClock(200);
      game.vote(p.id, (i + matches) % 2 === 0 ? 'a' : 'b');
    });
    assert.equal(game.reveal(), true);
    assert.equal(game.bracket.matchState, 'result');
    assert.ok([m.a, m.b].includes(m.winner));
    matches++;
    assert.equal(game.next(), true);
  }

  assert.equal(game.phase, 'champion');
  assert.ok(game.champion, 'a champion exists');
  assert.ok(game.champion.path.length >= 1, 'the champion beat at least one image');
  assert.equal(matches, n - 1, 'N images means N-1 matches');

  assert.equal(game.playAgain(), true);
  assert.equal(game.phase, 'submit');
  assert.equal(Object.keys(game.images).length, 0);
});

test('a 9-image tournament (3 per player) resolves to one champion in 8 matches', () => {
  const game = makeGame({ seed: 9 });
  const players = [game.addPlayer('Ann'), game.addPlayer('Bob'), game.addPlayer('Cid')];
  game.start();
  let id = 0;
  for (const p of players) {
    for (let i = 0; i < 3; i++) game.addMeme(p.id, `i${++id}`);
  }
  assert.equal(game.startTournament(), true);
  let guard = 0;
  while (game.phase === 'tournament' && guard++ < 500) {
    players.forEach((p) => game.vote(p.id, 'a'));
    game.reveal();
    game.next();
  }
  assert.equal(game.phase, 'champion');
  assert.equal(guard, id - 1);
});

test('a tie goes to the tiebreaker wheel', () => {
  const game = makeGame({ seed: 5 });
  const [p1, p2] = [game.addPlayer('Ann'), game.addPlayer('Bob')];
  game.start();
  game.addMeme(p1.id, 'img1');
  game.addMeme(p2.id, 'img2');
  game.startTournament();
  game.vote(p1.id, 'a');
  game.vote(p2.id, 'b');
  game.reveal();
  const m = game.currentMatch();
  assert.ok(m.tiebreak);
  assert.equal(m.tiebreak.slices.length, 2);
  assert.equal(m.score.a, 1);
  assert.equal(m.score.b, 1);
  const host = game.hostSnapshot();
  assert.equal(host.match.tiebreak.landing, m.tiebreak.landing);
});

test('phones never see results, owners or tiebreak data', () => {
  const game = makeGame({ seed: 6 });
  const [p1, p2] = [game.addPlayer('Ann'), game.addPlayer('Bob')];
  game.start();
  game.addMeme(p1.id, 'img1');
  game.addMeme(p2.id, 'img2');
  game.startTournament();
  game.vote(p1.id, 'a');

  const voting = JSON.stringify(game.playerSnapshot(p1.id));
  assert.ok(!voting.includes('winner'));
  assert.ok(!voting.includes('tiebreak'));
  assert.ok(!voting.includes('score'));
  assert.ok(!voting.includes('"aOwner"'));
  assert.equal(game.playerSnapshot(p1.id).match.myVote, 'a');
  assert.equal(game.playerSnapshot(p2.id).match.myVote, null);

  game.reveal();
  const result = JSON.stringify(game.playerSnapshot(p1.id).match);
  assert.ok(!result.includes('winner'));
  assert.ok(!result.includes('tiebreak'));
  assert.ok(!result.includes('Ann'), 'owner names stay off phones even on the result');
  assert.equal(game.playerSnapshot(p1.id).match.matchState, 'result');
  // the host, on the other hand, gets the reveal
  assert.equal(game.hostSnapshot().match.score.a, 1);
  assert.equal(game.hostSnapshot().match.aOwner.name, 'Ann');
});

test('VIP is the first player and handoff works', () => {
  const game = makeGame();
  const p1 = game.addPlayer('Ann');
  const p2 = game.addPlayer('Bob');
  assert.equal(game.vipId, p1.id);
  assert.equal(game.giveVip(p2.id), true);
  assert.equal(game.vipId, p2.id);
  game.kick(p2.id);
  assert.equal(game.vipId, p1.id);
});

test('VIP passes on after being disconnected', () => {
  const game = makeGame();
  const p1 = game.addPlayer('Ann');
  const p2 = game.addPlayer('Bob');
  game.setConnected(p1.id, false);
  assert.equal(game.passVipIfDisconnected(), true);
  assert.equal(game.vipId, p2.id);
});

test('kick in submit deletes the player and their images', () => {
  const game = makeGame();
  const p1 = game.addPlayer('Ann');
  const p2 = game.addPlayer('Bob');
  game.start();
  game.addMeme(p1.id, 'img1');
  game.addMeme(p2.id, 'img2');
  game.kick(p1.id);
  assert.equal(Object.keys(game.images).length, 1);
  assert.equal(game.players[p1.id], undefined);
  assert.equal(game.kick(p2.id), true); // room now has no players, still safe
});

test('new game keeps players and avatars, clears images and flags', () => {
  const game = makeGame();
  const p1 = game.addPlayer('Ann');
  const p2 = game.addPlayer('Bob');
  game.setAvatar(p1.id, 'av1');
  game.start();
  game.addMeme(p1.id, 'img1');
  game.addMeme(p2.id, 'img2');
  game.startTournament();
  // drive to the champion screen
  let guard = 0;
  while (game.phase === 'tournament' && guard++ < 20) {
    game.vote(p1.id, 'a');
    game.reveal();
    game.next();
  }
  assert.equal(game.phase, 'champion');
  assert.equal(game.newGame(), true);
  assert.equal(game.phase, 'lobby');
  assert.equal(Object.keys(game.images).length, 0);
  assert.equal(game.players[p1.id].avatarImgId, 'av1');
  assert.equal(game.players[p1.id].done, false);
  assert.equal(Object.keys(game.players).length, 2);
});

test('mid-game joiners are voters only', () => {
  const game = makeGame();
  const p1 = game.addPlayer('Ann');
  const p2 = game.addPlayer('Bob');
  game.start();
  game.addMeme(p1.id, 'img1');
  game.addMeme(p2.id, 'img2');
  game.startTournament();
  const late = game.addPlayer('Late');
  assert.equal(game.addMeme(late.id, 'x'), false);
  assert.equal(game.vote(late.id, 'a'), true);
});

test('a player can add as many images as they like (submit phase only)', () => {
  const game = makeGame();
  const p1 = game.addPlayer('Ann');
  const p2 = game.addPlayer('Bob');
  assert.equal(game.addMeme(p1.id, 'x'), false, 'not in submit phase yet');
  game.start();
  for (let i = 0; i < 12; i++) assert.equal(game.addMeme(p1.id, `m${i}`), true);
  assert.equal(game.memeCountOf(p1.id), 12, 'no per-player cap');
  assert.equal(game.removeMeme(p1.id, 'm5'), true);
  assert.equal(game.memeCountOf(p1.id), 11);
  assert.equal(game.removeMeme(p2.id, 'm0'), false, 'can only remove your own');
});

test('joining does not require pressing anything — players are ready on join', () => {
  const game = makeGame();
  const p1 = game.addPlayer('Ann');
  const p2 = game.addPlayer('Bob');
  assert.equal(game.setReady, undefined, 'there is no ready step any more');
  assert.equal(game.start(), true, 'two players who joined are enough to start');
  assert.equal(game.phase, 'submit');
  assert.equal(p1.done, false);
  assert.equal(p2.done, false);
});

test('a single image is not enough to start the tournament', () => {
  const game = makeGame();
  const p1 = game.addPlayer('Ann');
  const p2 = game.addPlayer('Bob');
  game.start();
  game.addMeme(p1.id, 'img1');
  assert.equal(game.startTournament(), false);
  game.addMeme(p2.id, 'img2');
  assert.equal(game.startTournament(), true);
});
