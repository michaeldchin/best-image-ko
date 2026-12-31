// Main screen. View-only: it just re-renders whatever snapshot the server sends.

import { Wheel } from './wheel.js';
import * as Anim from './anim.js';

const el = (id) => document.getElementById(id);
const stage = el('stage');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const socket = io({ path: basePath() + 'socket.io' });

function basePath() {
  return location.pathname.replace(/\/(host)?\/?$/, '/');
}

let state = null;
let era = null;
let arenaKey = null;
let animMatchKey = null;
let lobbySig = '';
let submitSig = '';
let championKey = null;
let lastCount = -1;

const wheel = new Wheel(el('wheel-canvas'));
const wheelDone = new Set();
let wheelRunningKey = null;
let wheelToken = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const initial = (name) => (String(name || '?').trim().slice(0, 1) || '?').toUpperCase();

// Each main screen opens its own lobby. The code lives in sessionStorage so a
// refresh re-attaches to the same game, while a new tab opens a new lobby.
// `/host?code=ABCD` attaches to a specific lobby (e.g. a second screen).
const CODE_KEY = 'best-image-ko.room.v1';
const queryCode = (new URLSearchParams(location.search).get('code') || '').trim().toUpperCase();
let wantedCode = queryCode || storedCode() || '';

function storedCode() {
  try {
    return sessionStorage.getItem(CODE_KEY) || '';
  } catch {
    return '';
  }
}
function rememberCode(code) {
  try {
    if (code) sessionStorage.setItem(CODE_KEY, code);
    else sessionStorage.removeItem(CODE_KEY);
  } catch {
    /* private mode: a refresh opens a new lobby */
  }
}

function hello() {
  const asked = wantedCode;
  socket.emit('hostHello', { code: asked }, (res) => {
    if (res && res.ok) {
      wantedCode = res.code;
      rememberCode(res.code);
      return;
    }
    if (!asked) return; // opening a new lobby failed: nothing left to try
    // That lobby is gone (server restarted). Drop the code and open a new one.
    wantedCode = '';
    rememberCode('');
    if (queryCode) {
      const url = new URL(location.href);
      url.searchParams.delete('code');
      history.replaceState(null, '', url);
    }
    hello();
  });
}

socket.on('connect', hello);
socket.on('state', (s) => {
  state = s;
  render();
});

// ─────────────────────────────── render ───────────────────────────────

function render() {
  if (!state) return;

  if (state.phase !== era) {
    era = state.phase;
    arenaKey = null;
    animMatchKey = null;
    championKey = null;
    lobbySig = '';
    submitSig = '';
    lastCount = -1;
    wheelDone.clear();
    cancelWheel();
    stage.dataset.view = '';
    stage.innerHTML = '';
    Anim.reset('phase:' + era);
    stage.classList.remove('phase-in');
    void stage.offsetWidth;
    stage.classList.add('phase-in');
    el('host-note').textContent = {
      lobby: '',
      submit: 'Send in 3 images each',
      tournament: '',
      champion: '',
    }[era] || '';
  }

  switch (state.phase) {
    case 'lobby':
      renderLobby();
      break;
    case 'submit':
      renderSubmit();
      break;
    case 'tournament':
      renderTournament();
      break;
    case 'champion':
      renderChampion();
      break;
  }
}

function ensureView(key, html) {
  if (stage.dataset.view === key) return false;
  stage.dataset.view = key;
  stage.innerHTML = html;
  return true;
}

/**
 * The wheel is on top of the result: while it spins we keep showing the
 * (still anonymous) arena underneath, and only swap in the result afterwards.
 */
function renderTournament() {
  const m = state.match;
  if (!m) return;

  ensureView(
    'tournament',
    `<div class="arena">
       <div class="arena-head">
         <div id="head-round"></div>
         <div class="mid" id="head-left"></div>
         <div class="right" id="head-votes"></div>
       </div>
       <div class="arena-body">
         <div class="side" id="side-a">
           <div class="side-img"><img id="img-a" alt=""></div>
           <div class="side-tag tag-a">A</div>
           <div class="side-foot hidden" id="foot-a">
             <span class="score" id="score-a"></span>
             <span class="owner" id="owner-a"></span>
           </div>
         </div>
         <div class="side" id="side-b">
           <div class="side-img"><img id="img-b" alt=""></div>
           <div class="side-tag tag-b">B</div>
           <div class="side-foot hidden" id="foot-b">
             <span class="score" id="score-b"></span>
             <span class="owner" id="owner-b"></span>
           </div>
         </div>
       </div>
     </div>`,
  );

  const stateKey = `${m.round}-${m.matchIndex}-${m.matchState}`;
  const tiebreakPending = m.matchState === 'result' && m.tiebreak && !wheelDone.has(stateKey);

  if (tiebreakPending) {
    if (arenaKey !== stateKey + '|pending') {
      buildArena(m, { revealed: false });
      arenaKey = stateKey + '|pending';
    }
    runWheel(m, stateKey);
    return;
  }

  if (wheelRunningKey && wheelRunningKey !== stateKey) cancelWheel();

  if (arenaKey !== stateKey) {
    buildArena(m, { revealed: m.matchState === 'result' });
    arenaKey = stateKey;
  }
  updateHead(m);
}

function buildArena(m, { revealed }) {
  el('img-a').src = `img/${m.a}`;
  el('img-b').src = `img/${m.b}`;
  el('img-a').alt = 'Image A';
  el('img-b').alt = 'Image B';

  const sideA = el('side-a');
  const sideB = el('side-b');
  const aWon = revealed && m.winnerSide === 'a';
  const bWon = revealed && m.winnerSide === 'b';
  sideA.classList.toggle('winner', aWon);
  sideA.classList.toggle('loser', bWon);
  sideB.classList.toggle('winner', bWon);
  sideB.classList.toggle('loser', aWon);

  el('foot-a').classList.toggle('hidden', !revealed);
  el('foot-b').classList.toggle('hidden', !revealed);
  if (revealed) {
    el('score-a').textContent = m.score.a;
    el('score-b').textContent = m.score.b;
    setOwner(el('owner-a'), m.aOwner);
    setOwner(el('owner-b'), m.bOwner);
  }

  const matchKey = `${m.round}-${m.matchIndex}`;
  if (animMatchKey !== matchKey) {
    animMatchKey = matchKey;
    Anim.reset('match:' + matchKey);
  }
  Anim.entrance(sideA, 'a');
  Anim.entrance(sideB, 'b');

  updateHead(m);
}

function setOwner(container, owner) {
  container.innerHTML = '';
  const av = document.createElement(owner.avatarImgId ? 'img' : 'span');
  if (owner.avatarImgId) {
    av.src = `img/${owner.avatarImgId}`;
    av.alt = '';
  } else {
    av.className = 'av-ph';
    av.textContent = initial(owner.name);
  }
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = owner.name;
  container.append(av, name);
}

function updateHead(m) {
  const roundLabel = m.isFinal ? 'Final' : `Round ${m.round}`;
  el('head-round').textContent = `${roundLabel} · Match ${m.matchNumber} of ${m.matchTotal}`;
  el('head-left').textContent = `Images left: ${m.imagesLeft}`;
  el('head-votes').textContent = m.matchState === 'result' ? '' : `Votes: ${m.votesCount} / ${m.votersNeeded}`;
}

// ─────────────────────────────── wheel ───────────────────────────────

async function runWheel(m, stateKey) {
  if (wheelRunningKey === stateKey) return;
  wheelRunningKey = stateKey;
  const token = ++wheelToken;
  const tb = m.tiebreak;
  const layer = el('wheel-layer');
  const speed = el('speed-bonus');

  layer.classList.remove('hidden');
  speed.classList.add('hidden');
  speed.classList.remove('pop-in');
  wheel.stop();
  wheel.setSlices(tb.slices.map((s) => ({ side: s.side, name: s.name })));

  // 1. equal slices for a beat
  await sleep(1500);
  if (token !== wheelToken) return;

  // 2. speed bonus reveal
  if (tb.speedBonus) {
    speed.classList.remove('hidden');
    void speed.offsetWidth;
    speed.classList.add('pop-in');
    await wheel.animateWeights(tb.slices.map((s) => s.weight), 460);
    if (token !== wheelToken) return;
    await sleep(420);
    if (token !== wheelToken) return;
  }

  // 3. spin to the slice the server picked
  await wheel.spinTo(tb.landing, reduceMotion ? 700 : 3600);
  if (token !== wheelToken) return;

  await sleep(900);
  if (token !== wheelToken) return;

  layer.classList.add('hidden');
  speed.classList.add('hidden');
  wheelRunningKey = null;
  wheelDone.add(stateKey);
  render();
}

function cancelWheel() {
  wheelToken++;
  wheelRunningKey = null;
  wheel.stop();
  el('wheel-layer').classList.add('hidden');
  el('speed-bonus').classList.add('hidden');
}

// ─────────────────────────────── lobby ───────────────────────────────

function gridCols(n) {
  if (n <= 2) return Math.max(n, 1);
  if (n <= 4) return n;
  if (n <= 8) return 4;
  if (n <= 12) return 6;
  return 8;
}

function renderLobby() {
  const hide = !!state.hideJoinInfo;
  ensureView(
    'lobby',
    `<div class="lobby ${hide ? 'alone' : ''}">
       <aside class="join-panel ${hide ? 'hidden-info' : ''}" id="join-panel">
         <div class="join-title">Scan to join</div>
         <img class="qr" src="qr.svg" alt="Join QR code">
         <div class="join-url" id="join-url"></div>
         <div class="room-code"><span>CODE</span><b id="join-code"></b></div>
       </aside>
       <section class="players-panel">
         <h2 class="players-title" id="players-title"></h2>
         <div class="player-grid" id="player-grid"></div>
       </section>
     </div>`,
  );

  el('join-url').textContent = state.joinUrl;
  el('join-code').textContent = state.roomCode;
  const qr = stage.querySelector('.qr');
  if (qr) {
    const want = `qr.svg?code=${encodeURIComponent(state.roomCode)}`;
    if (qr.getAttribute('src') !== want) qr.src = want;
  }
  el('players-title').textContent = state.players.length
    ? `Players (${state.players.length})`
    : 'Waiting for players…';

  const sig = JSON.stringify(state.players);
  if (sig === lobbySig) return;
  lobbySig = sig;

  const grid = el('player-grid');
  const cols = gridCols(state.players.length || 1);
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  grid.style.maxWidth = `min(100%, ${cols * 23}vh)`;
  grid.innerHTML = '';
  for (const p of state.players) {
    const tile = makeTile(p, {
      status: p.ready ? 'ready' : '',
      klass: p.ready ? 'p-status ready' : 'p-status',
      avatarKlass: p.ready ? 'p-avatar ready' : 'p-avatar',
    });
    grid.appendChild(tile);
    Anim.entrance(tile, 'player:' + p.id);
  }
}

function makeTile(p, { status, klass, avatarKlass }) {
  const tile = document.createElement('div');
  tile.className = 'p-tile' + (p.connected ? '' : ' offline');

  const av = document.createElement('div');
  av.className = avatarKlass;
  if (p.avatarImgId) {
    const img = document.createElement('img');
    img.src = `img/${p.avatarImgId}`;
    img.alt = '';
    av.appendChild(img);
  } else {
    av.textContent = initial(p.name);
  }
  if (p.isVip) {
    const star = document.createElement('div');
    star.className = 'p-star';
    star.textContent = '★';
    av.appendChild(star);
  }

  const name = document.createElement('div');
  name.className = 'p-name';
  name.textContent = p.name;

  const st = document.createElement('div');
  st.className = klass;
  st.textContent = status;

  tile.append(av, name, st);
  return tile;
}

// ─────────────────────────────── submit ───────────────────────────────

function renderSubmit() {
  ensureView(
    'submit',
    `<div class="submit-view">
       <div class="counter" id="counter">
         <span class="counter-label">IMAGES</span>
         <span class="counter-num" id="counter-num">0</span>
       </div>
       <div class="player-grid" id="submit-grid"></div>
     </div>`,
  );

  const num = el('counter-num');
  if (state.imageCount !== lastCount) {
    lastCount = state.imageCount;
    num.textContent = String(state.imageCount);
    if (!reduceMotion) {
      el('counter').classList.remove('pop');
      void el('counter').offsetWidth;
      el('counter').classList.add('pop');
    }
  }

  const sig = JSON.stringify(state.players);
  if (sig === submitSig) return;
  submitSig = sig;

  const grid = el('submit-grid');
  const cols = gridCols(state.players.length || 1);
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  grid.style.maxWidth = `min(100%, ${cols * 23}vh)`;
  grid.innerHTML = '';
  for (const p of state.players) {
    const status = `${p.imageCount}/${state.imagesPerPlayer}${p.done ? ' · done' : ''}`;
    const tile = makeTile(p, {
      status,
      klass: p.done ? 'p-status ready' : 'p-status',
      avatarKlass: p.done ? 'p-avatar ready' : 'p-avatar',
    });
    grid.appendChild(tile);
    Anim.entrance(tile, 'player:' + p.id);
  }
}

// ─────────────────────────────── champion ───────────────────────────────

function renderChampion() {
  const c = state.champion;
  if (!c) return;
  ensureView(
    'champion',
    `<div class="champion">
       <div class="champ-kicker">WINNER</div>
       <div class="champ-img"><img id="champ-img" alt="Winning image"></div>
       <div class="champ-meta">
         <span id="champ-av"></span>
         <div class="name" id="champ-name"></div>
       </div>
       <div class="champ-path" id="champ-path"></div>
     </div>`,
  );

  if (championKey === c.imgId) return;
  championKey = c.imgId;

  const img = el('champ-img');
  img.src = `img/${c.imgId}`;
  Anim.entrance(img, 'champion-img');

  const av = el('champ-av');
  av.innerHTML = '';
  if (c.avatarImgId) {
    const a = document.createElement('img');
    a.src = `img/${c.avatarImgId}`;
    a.alt = '';
    av.appendChild(a);
  } else {
    const span = document.createElement('span');
    span.className = 'av-ph';
    span.textContent = initial(c.name);
    av.appendChild(span);
  }
  Anim.entrance(av, 'champion-avatar');

  el('champ-name').textContent = c.name;
  el('champ-path').textContent = c.path.length
    ? 'beat ' +
      c.path
        .map((p) => {
          const how = p.tiebreak ? ' via speed bonus' : '';
          return `${p.opponentName} (${p.won}–${p.lost}${how})`;
        })
        .join(', ')
    : '';
}
