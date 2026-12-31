// Pure game logic. No I/O, no sockets, no timers — everything is injected
// (rng, now) so the whole thing is deterministic under test.

import { randomBytes } from 'node:crypto';

export const IMAGES_PER_PLAYER = 3;
export const NAME_MAX = 16;

const rid = (bytes = 9) => randomBytes(bytes).toString('base64url');

export function cleanName(name) {
  return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}

export function makeRoomCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let out = '';
  for (const byte of randomBytes(4)) out += letters[byte % letters.length];
  return out;
}

export function shuffle(list, rng = Math.random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Speed-weighted tiebreaker (§1.5).
 *
 *   weight = 2 - (t - t_fastest) / (t_slowest - t_fastest)
 *
 * The fastest voter gets 2.0, the slowest 1.0, everybody else lands linearly
 * in between. If every time is identical (or nobody voted) all weights are 1
 * and the "speed bonus" step is skipped.
 *
 * Returns slices in a stable order plus the slice the wheel must land on.
 */
export function computeTiebreak(votes, players, rng = Math.random) {
  const entries = Object.entries(votes || {});

  if (entries.length === 0) {
    // 0–0 tie: plain A/B wheel, equal slices, no speed bonus.
    const slices = [
      { side: 'a', weight: 1, playerId: null, name: 'A', ms: 0 },
      { side: 'b', weight: 1, playerId: null, name: 'B', ms: 0 },
    ];
    const landing = rng() < 0.5 ? 0 : 1;
    return { slices, landing, winnerSide: slices[landing].side, speedBonus: false };
  }

  const times = entries.map(([, v]) => v.ms);
  const tFast = Math.min(...times);
  const tSlow = Math.max(...times);
  const speedBonus = tSlow > tFast;

  const slices = entries.map(([playerId, v]) => ({
    side: v.side,
    playerId,
    name: players?.[playerId]?.name || 'Player',
    ms: v.ms,
    weight: speedBonus ? 2 - (v.ms - tFast) / (tSlow - tFast) : 1,
  }));

  const total = slices.reduce((sum, s) => sum + s.weight, 0);
  let roll = rng() * total;
  let landing = slices.length - 1;
  for (let i = 0; i < slices.length; i++) {
    roll -= slices[i].weight;
    if (roll < 0) {
      landing = i;
      break;
    }
  }

  return { slices, landing, winnerSide: slices[landing].side, speedBonus };
}

/** Round 1: shuffled, padded to a power of two with random byes. */
export function buildBracket(imageIds, ownerOf, rng = Math.random) {
  if (imageIds.length < 2) throw new Error('Need at least 2 images');

  let size = 1;
  while (size < imageIds.length) size *= 2;
  const byeCount = size - imageIds.length;

  let byeImages = [];
  let paired = [];
  for (let attempt = 0; attempt < 50; attempt++) {
    const shuffled = shuffle(imageIds, rng);
    byeImages = shuffled.slice(0, byeCount);
    paired = shuffled.slice(byeCount);
    let ok = true;
    for (let i = 0; i < paired.length; i += 2) {
      if (ownerOf(paired[i]) === ownerOf(paired[i + 1])) {
        ok = false;
        break;
      }
    }
    if (ok) break;
  }

  const matches = [];
  for (let i = 0; i < paired.length; i += 2) {
    matches.push(newMatch(paired[i], paired[i + 1]));
  }
  for (const img of byeImages) {
    const m = newMatch(img, null);
    m.winner = img; // a bye is resolved before it is ever shown
    m.bye = true;
    matches.push(m);
  }

  return { rounds: [shuffle(matches, rng)], round: 0, match: 0, matchState: 'voting', openedAt: 0 };
}

function newMatch(a, b) {
  return { a, b, winner: null, votes: {}, score: null, tiebreak: null, finalized: false, bye: false };
}

function pairWinners(round) {
  const winners = round.map((m) => m.winner);
  const matches = [];
  for (let i = 0; i < winners.length; i += 2) {
    matches.push(newMatch(winners[i], winners[i + 1]));
  }
  return matches;
}

export class Game {
  constructor({ roomCode = makeRoomCode(), rng = Math.random, now = Date.now } = {}) {
    this.roomCode = roomCode;
    this.rng = rng;
    this.now = now;

    this.phase = 'lobby'; // lobby | submit | tournament | champion
    this.vipId = null;
    this.players = {}; // id -> player
    this.images = {}; // imgId -> { ownerId }   (meme uploads only)
    this.bracket = null;
    this.champion = null;
  }

  // ─────────────────────────────── players ───────────────────────────────

  addPlayer(name) {
    const player = {
      id: 'p_' + rid(6),
      token: rid(18),
      name: cleanName(name) || 'Player',
      avatarImgId: null,
      ready: false,
      done: false,
      connected: true,
      kicked: false,
    };
    this.players[player.id] = player;
    if (!this.vipId || !this.isActive(this.players[this.vipId])) this.vipId = player.id;
    return player;
  }

  isActive(p) {
    return !!p && !p.kicked;
  }

  rejoin(playerId, token) {
    const p = this.players[playerId];
    if (!p || p.kicked || p.token !== token) return null;
    p.connected = true;
    return p;
  }

  setConnected(playerId, connected) {
    const p = this.players[playerId];
    if (!p) return;
    p.connected = !!connected;
    // A dropped VIP keeps control for a short grace period; the caller decides
    // when to hand it over (see passVipIfDisconnected).
  }

  setName(playerId, name) {
    const p = this.players[playerId];
    const clean = cleanName(name);
    if (!p || !clean) return false;
    if (this.phase !== 'lobby' && this.phase !== 'submit') return false;
    p.name = clean;
    return true;
  }

  setReady(playerId, ready) {
    const p = this.players[playerId];
    if (!p || this.phase !== 'lobby') return false;
    p.ready = !!ready;
    return true;
  }

  setDone(playerId, done) {
    const p = this.players[playerId];
    if (!p || this.phase !== 'submit') return false;
    p.done = !!done;
    return true;
  }

  setAvatar(playerId, imgId) {
    const p = this.players[playerId];
    if (!p) return false;
    if (this.phase !== 'lobby' && this.phase !== 'submit') return false;
    p.avatarImgId = imgId;
    return true;
  }

  // ─────────────────────────────── images ────────────────────────────────

  memeCountOf(playerId) {
    return this.imagesOf(playerId).length;
  }

  imagesOf(playerId) {
    return Object.keys(this.images).filter((id) => this.images[id].ownerId === playerId);
  }

  addMeme(playerId, imgId) {
    const p = this.players[playerId];
    if (!p || p.kicked || this.phase !== 'submit') return false;
    if (this.memeCountOf(playerId) >= IMAGES_PER_PLAYER) return false;
    this.images[imgId] = { ownerId: playerId };
    return true;
  }

  removeMeme(playerId, imgId) {
    const img = this.images[imgId];
    if (!img || img.ownerId !== playerId || this.phase !== 'submit') return false;
    delete this.images[imgId];
    return true;
  }

  ownerOf(imgId) {
    return this.images[imgId]?.ownerId ?? null;
  }

  ownerInfo(imgId) {
    const player = this.players[this.ownerOf(imgId)];
    return player
      ? { id: player.id, name: player.name, avatarImgId: player.avatarImgId }
      : { id: null, name: 'Unknown', avatarImgId: null };
  }

  // ─────────────────────────────── lifecycle ─────────────────────────────

  activePlayers() {
    return Object.values(this.players).filter((p) => !p.kicked);
  }

  connectedPlayers() {
    return this.activePlayers().filter((p) => p.connected);
  }

  notReadyCount() {
    return this.activePlayers().filter((p) => !p.ready).length;
  }

  notDoneCount() {
    return this.activePlayers().filter((p) => !p.done).length;
  }

  start() {
    if (this.phase !== 'lobby') return false;
    if (this.activePlayers().length < 2) return false;
    this.phase = 'submit';
    for (const p of this.activePlayers()) {
      p.done = false;
      p.ready = true;
    }
    return true;
  }

  startTournament() {
    if (this.phase !== 'submit') return false;
    const ids = Object.keys(this.images);
    if (ids.length < 2) return false;
    this.bracket = buildBracket(ids, (id) => this.ownerOf(id), this.rng);
    this.bracket.openedAt = this.now();
    this.champion = null;
    this.phase = 'tournament';
    this._skipResolved();
    if (this._isRoundDone()) return this._finishRound();
    return true;
  }

  currentMatch() {
    if (!this.bracket) return null;
    const round = this.bracket.rounds[this.bracket.round];
    return round ? round[this.bracket.match] ?? null : null;
  }

  currentRound() {
    return this.bracket ? this.bracket.rounds[this.bracket.round] : null;
  }

  vote(playerId, side) {
    const p = this.players[playerId];
    if (!p || p.kicked || !p.connected) return false;
    if (this.phase !== 'tournament' || !this.bracket) return false;
    if (this.bracket.matchState !== 'voting') return false;
    if (side !== 'a' && side !== 'b') return false;
    const match = this.currentMatch();
    if (!match) return false;
    // A changed vote takes the new time, so switching costs you speed.
    match.votes[playerId] = { side, ms: Math.max(0, this.now() - this.bracket.openedAt) };
    return true;
  }

  /** Reveal the current match: count votes, run the tiebreaker if tied. */
  reveal() {
    if (this.phase !== 'tournament' || !this.bracket) return false;
    if (this.bracket.matchState !== 'voting') return false;
    const match = this.currentMatch();
    if (!match) return false;

    const score = { a: 0, b: 0 };
    for (const v of Object.values(match.votes)) score[v.side]++;
    match.score = score;

    if (score.a === score.b) {
      match.tiebreak = computeTiebreak(match.votes, this.players, this.rng);
      match.winner = match.tiebreak.winnerSide === 'a' ? match.a : match.b;
    } else {
      match.winner = score.a > score.b ? match.a : match.b;
    }

    match.finalized = true;
    this.bracket.matchState = 'result';
    return true;
  }

  /** Result state → next match (or next round, or champion). */
  next() {
    if (this.phase !== 'tournament' || !this.bracket) return false;
    if (this.bracket.matchState !== 'result') return false;

    const round = this.currentRound();
    this.bracket.matchState = 'voting';
    this.bracket.match++;

    if (this.bracket.match >= round.length) {
      if (round.length === 1) return this._crown(round[0].winner);
      const nextRound = pairWinners(round);
      this.bracket.rounds.push(nextRound);
      this.bracket.round++;
      this.bracket.match = 0;
    }

    this._skipResolved();
    this.bracket.openedAt = this.now();
    return true;
  }

  _skipResolved() {
    const b = this.bracket;
    for (;;) {
      const round = b.rounds[b.round];
      if (!round) return;
      if (b.match < round.length) {
        if (round[b.match].bye) {
          b.match++;
          continue;
        }
        return;
      }
      if (round.length === 1) return;
      b.rounds.push(pairWinners(round));
      b.round++;
      b.match = 0;
    }
  }

  _isRoundDone() {
    const round = this.currentRound();
    return !!round && this.bracket.match >= round.length;
  }

  _finishRound() {
    const round = this.currentRound();
    if (round.length === 1) return this._crown(round[0].winner);
    this.bracket.rounds.push(pairWinners(round));
    this.bracket.round++;
    this.bracket.match = 0;
    this.bracket.matchState = 'voting';
    this.bracket.openedAt = this.now();
    return true;
  }

  _crown(imgId) {
    this.phase = 'champion';
    this.bracket.matchState = 'result';
    const owner = this.ownerInfo(imgId);
    const path = [];
    for (const round of this.bracket.rounds) {
      for (const m of round) {
        if (m.bye || m.winner !== imgId) continue;
        const opponent = m.a === imgId ? m.b : m.a;
        const wonSide = m.a === imgId ? 'a' : 'b';
        path.push({
          round: this.bracket.rounds.indexOf(round) + 1,
          opponentImgId: opponent,
          opponent: this.ownerInfo(opponent),
          won: m.score ? m.score[wonSide] : 0,
          lost: m.score ? m.score[wonSide === 'a' ? 'b' : 'a'] : 0,
          tiebreak: !!m.tiebreak,
        });
      }
    }
    this.champion = {
      imgId,
      ownerId: owner.id,
      name: owner.name,
      avatarImgId: owner.avatarImgId,
      path,
    };
    return true;
  }

  imagesLeft() {
    if (!this.bracket) return Object.keys(this.images).length;
    let eliminated = 0;
    for (const round of this.bracket.rounds) {
      for (const m of round) if (!m.bye && m.finalized) eliminated++;
    }
    return Object.keys(this.images).length - eliminated;
  }

  playAgain() {
    if (this.phase !== 'champion') return false;
    for (const p of this.activePlayers()) p.done = false;
    this.images = {};
    this.bracket = null;
    this.champion = null;
    this.phase = 'submit';
    return true;
  }

  newGame() {
    for (const p of this.activePlayers()) {
      p.ready = false;
      p.done = false;
    }
    this.images = {};
    this.bracket = null;
    this.champion = null;
    this.phase = 'lobby';
    return true;
  }

  kick(playerId) {
    const p = this.players[playerId];
    if (!p || p.kicked) return false;
    p.connected = false;
    if (this.phase === 'lobby') {
      delete this.players[playerId];
    } else if (this.phase === 'submit') {
      for (const id of this.imagesOf(playerId)) delete this.images[id];
      delete this.players[playerId];
    } else {
      // Their images stay in the bracket; they just can't vote any more.
      p.kicked = true;
    }
    if (this.vipId === playerId) this.vipId = null;
    this._fixVip();
    return true;
  }

  giveVip(playerId) {
    const p = this.players[playerId];
    if (!this.isActive(p)) return false;
    this.vipId = playerId;
    return true;
  }

  /** VIP dropped: hand it to the next connected player after the grace period. */
  passVipIfDisconnected() {
    const vip = this.players[this.vipId];
    if (this.isActive(vip) && vip.connected) return false;
    const before = this.vipId;
    this._fixVip();
    return this.vipId !== before;
  }

  _fixVip() {
    if (this.isActive(this.players[this.vipId]) && this.players[this.vipId].connected) return;
    const next = this.connectedPlayers()[0] || this.activePlayers()[0];
    this.vipId = next ? next.id : null;
  }

  // ─────────────────────────────── snapshots ─────────────────────────────

  votersNeeded() {
    return this.connectedPlayers().length;
  }

  _playersView() {
    return this.activePlayers().map((p) => ({
      id: p.id,
      name: p.name,
      avatarImgId: p.avatarImgId,
      ready: p.ready,
      done: p.done,
      connected: p.connected,
      isVip: p.id === this.vipId,
      imageCount: this.memeCountOf(p.id),
    }));
  }

  _championView() {
    if (!this.champion) return null;
    return {
      imgId: this.champion.imgId,
      ownerId: this.champion.ownerId,
      name: this.champion.name,
      avatarImgId: this.champion.avatarImgId,
      path: this.champion.path.map((p) => ({
        round: p.round,
        opponentImgId: p.opponentImgId,
        opponentName: p.opponent.name,
        opponentAvatarImgId: p.opponent.avatarImgId,
        won: p.won,
        lost: p.lost,
        tiebreak: p.tiebreak,
      })),
    };
  }

  /** Everything the main screen is allowed to see. */
  hostSnapshot() {
    const b = this.bracket;
    let match = null;
    if (this.phase === 'tournament' && b) {
      const round = this.currentRound();
      const m = this.currentMatch();
      if (round && m) {
        const votes = Object.values(m.votes);
        const score = { a: 0, b: 0 };
        for (const v of votes) score[v.side]++;
        const revealed = b.matchState === 'result';
        const real = round.filter((x) => !x.bye);
        match = {
          round: b.round + 1,
          matchIndex: b.match,
          matchCount: round.length,
          matchNumber: real.indexOf(m) + 1,
          matchTotal: real.length,
          isFinal: round.length === 1,
          matchState: b.matchState,
          a: m.a,
          b: m.b,
          votesCount: votes.length,
          votersNeeded: this.votersNeeded(),
          imagesLeft: this.imagesLeft(),
          revealed,
          score: revealed ? score : null,
          winner: revealed ? m.winner : null,
          winnerSide: revealed ? (m.winner === m.a ? 'a' : 'b') : null,
          aOwner: revealed ? this.ownerInfo(m.a) : null,
          bOwner: revealed ? this.ownerInfo(m.b) : null,
          tiebreak: revealed && m.tiebreak
            ? {
                slices: m.tiebreak.slices.map((s) => ({
                  side: s.side,
                  name: s.name,
                  weight: s.weight,
                })),
                landing: m.tiebreak.landing,
                winnerSide: m.tiebreak.winnerSide,
                speedBonus: m.tiebreak.speedBonus,
              }
            : null,
        };
      }
    }
    return {
      phase: this.phase,
      roomCode: this.roomCode,
      vipId: this.vipId,
      players: this._playersView(),
      imageCount: Object.keys(this.images).length,
      imagesPerPlayer: IMAGES_PER_PLAYER,
      notReadyCount: this.notReadyCount(),
      notDoneCount: this.notDoneCount(),
      match,
      champion: this._championView(),
    };
  }

  /**
   * Everything one phone is allowed to see. Never includes results, vote
   * splits, tiebreak data or (during voting) who owns which image.
   */
  playerSnapshot(playerId) {
    const me = this.players[playerId];
    const isVip = this.vipId === playerId;
    const view = {
      phase: this.phase,
      roomCode: this.roomCode,
      imagesPerPlayer: IMAGES_PER_PLAYER,
      players: this._playersView(),
      you: me
        ? {
            id: me.id,
            name: me.name,
            avatarImgId: me.avatarImgId,
            ready: me.ready,
            done: me.done,
            kicked: me.kicked,
            isVip,
            images: this.imagesOf(playerId),
          }
        : null,
      canStart: this.phase === 'lobby' && this.activePlayers().length >= 2,
      canStartTournament: this.phase === 'submit' && Object.keys(this.images).length >= 2,
      match: null,
      champion: null,
    };

    if (this.phase === 'tournament' && this.bracket) {
      const round = this.currentRound();
      const m = this.currentMatch();
      if (round && m) {
        const votes = Object.values(m.votes);
        view.match = {
          round: this.bracket.round + 1,
          matchIndex: this.bracket.match,
          matchCount: round.length,
          isFinal: round.length === 1,
          matchState: this.bracket.matchState,
          a: m.a,
          b: m.b,
          myVote: m.votes[playerId]?.side ?? null,
          canVote: !!me && !me.kicked && me.connected && this.bracket.matchState === 'voting',
          // Only the VIP gets the tally, for the "Reveal (5/7 voted)" label.
          votesCount: isVip ? votes.length : null,
          votersNeeded: isVip ? this.votersNeeded() : null,
        };
      }
    }

    if (this.phase === 'champion' && isVip) {
      view.champion = { exists: true };
    }

    return view;
  }
}
