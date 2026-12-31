// Phone page: joining, submitting images, voting and the VIP controls.

import { autoSquare, cropFile } from './cropper.js';

const el = (id) => document.getElementById(id);
const socket = io({ path: basePath() + 'socket.io' });

function basePath() {
  return location.pathname.replace(/\/(host)?\/?$/, '/');
}

const STORE_KEY = 'best-image-ko.v1';
const SCREENS = ['join', 'lobby', 'submit', 'vote', 'result', 'champion', 'removed'];
const params = new URLSearchParams(location.search);
const urlCode = (params.get('code') || '').trim().toUpperCase();

let state = null;
let myId = null;
let pendingJoinAvatar = null;
let joinAvatarUrl = null;
let slotsSig = null;
let voteKey = null;
let toastTimer = null;

// ─────────────────────────────── storage ───────────────────────────────

function loadIdentity() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
  } catch {
    return null;
  }
}
function saveIdentity(value) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(value));
  } catch {
    /* private mode: just don't remember */
  }
}
function clearIdentity() {
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    /* ignore */
  }
}

function emit(event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload === undefined ? {} : payload, (res) => resolve(res || { ok: false }));
  });
}

function toast(text) {
  const t = el('toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

// ─────────────────────────────── joining ───────────────────────────────

function init() {
  const saved = loadIdentity();
  el('in-code').value = urlCode || saved?.code || '';
  el('in-name').value = saved?.name || '';
  updateJoinAvatar();
  showScreen('join');
}

socket.on('connect', async () => {
  const saved = loadIdentity();
  if (!saved?.playerId || !saved?.token) return;
  const code = saved.code || urlCode;
  if (!code) return;
  const res = await emit('join', {
    code,
    name: saved.name,
    playerId: saved.playerId,
    token: saved.token,
  });
  if (res.ok) {
    myId = res.playerId;
    saveIdentity({ playerId: res.playerId, token: res.token, code, name: res.name });
  } else {
    el('in-code').value = code;
    el('join-error').textContent = res.error || '';
    showScreen('join');
  }
});

socket.on('disconnect', () => toast('Reconnecting…'));

socket.on('state', (s) => {
  if (s && s.removed) {
    clearIdentity();
    state = null;
    myId = null;
    showScreen('removed');
    return;
  }
  state = s;
  if (state.you) myId = state.you.id;
  render();
});

el('join-btn').addEventListener('click', async () => {
  const code = el('in-code').value.trim().toUpperCase();
  const name = el('in-name').value.trim();
  if (!code) {
    el('join-error').textContent = 'Enter the room code shown on the main screen.';
    return;
  }
  if (!name) {
    el('join-error').textContent = 'Enter a name.';
    return;
  }
  el('join-error').textContent = '';
  el('join-btn').disabled = true;
  const res = await emit('join', { code, name });
  el('join-btn').disabled = false;
  if (!res.ok) {
    el('join-error').textContent = res.error || 'Could not join that game.';
    return;
  }
  myId = res.playerId;
  saveIdentity({ playerId: res.playerId, token: res.token, code, name: res.name });
  if (pendingJoinAvatar) {
    const blob = pendingJoinAvatar;
    pendingJoinAvatar = null;
    await uploadAvatar(blob);
  }
});

el('in-name').addEventListener('input', updateJoinAvatar);

el('join-photo-btn').addEventListener('click', async () => {
  const blob = await pickAndCrop('Choose your profile picture');
  if (!blob) return;
  pendingJoinAvatar = blob;
  if (joinAvatarUrl) URL.revokeObjectURL(joinAvatarUrl);
  joinAvatarUrl = URL.createObjectURL(blob);
  updateJoinAvatar();
});

el('rejoin-btn').addEventListener('click', () => {
  clearIdentity();
  state = null;
  myId = null;
  el('in-code').value = urlCode || '';
  el('in-name').value = '';
  el('join-error').textContent = '';
  showScreen('join');
});

function updateJoinAvatar() {
  const box = el('join-avatar');
  box.innerHTML = '';
  if (joinAvatarUrl) {
    const img = document.createElement('img');
    img.src = joinAvatarUrl;
    img.alt = '';
    box.appendChild(img);
  } else {
    box.textContent = initial(el('in-name').value);
  }
}

// ─────────────────────────────── images ───────────────────────────────

/** Open the picker; resolves with every chosen file (the input is `multiple`). */
function pickFiles() {
  return new Promise((resolve) => {
    const input = el('file-input');
    input.value = '';
    const done = (files) => {
      input.onchange = null;
      input.oncancel = null;
      resolve(files);
    };
    input.onchange = () => done(Array.from(input.files || []));
    input.oncancel = () => done([]);
    input.click();
  });
}

async function pickAndCrop(title) {
  const [file] = await pickFiles();
  if (!file) return null;
  return cropFile(file, { title });
}

async function uploadAvatar(blob) {
  const res = await emit('setAvatar', await blob.arrayBuffer());
  if (!res.ok) toast(res.error || 'Could not set your photo.');
}

/**
 * Pick any number of files and upload each one. Every photo is turned into a
 * square automatically: the whole image fits inside, white padding fills the
 * gaps (no cropper, no per-player limit).
 */
async function addMeme() {
  if (!state || state.phase !== 'submit') return;
  const files = await pickFiles();
  if (!files.length) return;

  let uploaded = 0;
  let failed = 0;
  for (const [i, file] of files.entries()) {
    if (files.length > 1) toast(`Uploading ${i + 1} of ${files.length}…`);
    try {
      const blob = await autoSquare(file);
      const res = await emit('addMeme', await blob.arrayBuffer());
      if (res.ok) uploaded++;
      else {
        failed++;
        toast(res.error || 'Upload failed.');
      }
    } catch {
      failed++;
    }
  }

  if (files.length > 1) {
    toast(`Added ${uploaded} image${uploaded === 1 ? '' : 's'}${failed ? `, ${failed} skipped` : ''}.`);
  } else if (!uploaded && !failed) {
    toast('Upload failed.');
  } else if (!uploaded && failed) {
    toast('That file could not be added.');
  }
}

// ─────────────────────────────── controls ───────────────────────────────

el('lobby-photo-btn').addEventListener('click', async () => {
  const blob = await pickAndCrop('Change your profile picture');
  if (blob) await uploadAvatar(blob);
});

el('lobby-name').addEventListener('change', () => {
  const name = el('lobby-name').value.trim();
  if (name) emit('setName', { name });
});

el('start-btn').addEventListener('click', async () => {
  const res = await emit('start', {});
  if (!res.ok) toast('Need at least 2 players.');
});

el('done-btn').addEventListener('click', () => {
  emit('setDone', { done: !state?.you?.done });
});

el('tournament-btn').addEventListener('click', async () => {
  const notDone = (state?.players || []).filter((p) => !p.done).length;
  if (notDone > 0) {
    const msg = `${notDone} player${notDone === 1 ? " hasn't" : "s haven't"} pressed Done. Start anyway?`;
    if (!window.confirm(msg)) return;
  }
  const res = await emit('startTournament', {});
  if (!res.ok) toast('You need at least 2 images.');
});

el('vote-a').addEventListener('click', () => emit('vote', { side: 'a' }));
el('vote-b').addEventListener('click', () => emit('vote', { side: 'b' }));
el('reveal-btn').addEventListener('click', () => emit('next', {}));
el('next-btn').addEventListener('click', () => emit('next', {}));

el('again-btn').addEventListener('click', () => emit('playAgain', {}));
el('newgame-btn').addEventListener('click', () => {
  if (!window.confirm('Start a new game? Everyone goes back to the lobby.')) return;
  emit('newGame', {});
});

// ─────────────────────────────── rendering ───────────────────────────────

function showScreen(name) {
  for (const s of SCREENS) el('screen-' + s).classList.toggle('hidden', s !== name);
}

function initial(name) {
  return (String(name || '').trim().slice(0, 1) || '?').toUpperCase();
}

function avatarEl(p, className) {
  const box = document.createElement('div');
  box.className = className;
  if (p.avatarImgId) {
    const img = document.createElement('img');
    img.src = `img/${p.avatarImgId}`;
    img.alt = '';
    box.appendChild(img);
  } else {
    box.textContent = initial(p.name);
  }
  return box;
}

function render() {
  if (!state) return;
  switch (state.phase) {
    case 'lobby':
      showScreen('lobby');
      renderLobby();
      break;
    case 'submit':
      showScreen('submit');
      renderSubmit();
      break;
    case 'tournament':
      if (state.match?.matchState === 'result') {
        showScreen('result');
        renderResult();
      } else {
        showScreen('vote');
        renderVote();
      }
      break;
    case 'champion':
      showScreen('champion');
      renderChampion();
      break;
    default:
      showScreen('join');
  }
}

function renderLobby() {
  const you = state.you;
  if (!you) return;

  const avatar = el('lobby-avatar');
  avatar.innerHTML = '';
  if (you.avatarImgId) {
    const img = document.createElement('img');
    img.src = `img/${you.avatarImgId}`;
    img.alt = '';
    avatar.appendChild(img);
  } else {
    avatar.textContent = initial(you.name);
  }

  const nameInput = el('lobby-name');
  if (document.activeElement !== nameInput && nameInput.value !== you.name) nameInput.value = you.name;

  const vip = !!you.isVip;
  el('lobby-vip').classList.toggle('hidden', !vip);
  el('lobby-manage').classList.toggle('hidden', !vip);

  if (vip) {
    el('start-btn').disabled = !state.canStart;
    el('lobby-vip-hint').textContent = state.canStart
      ? `${state.players.length} players in — start whenever you like.`
      : 'Waiting for at least one more player…';
  }

  el('lobby-count').textContent = String(state.players.length);
  renderMiniGrid(el('lobby-players'), 'lobby');
  if (vip) renderManage(el('lobby-manage-list'));
}

function renderSubmit() {
  const you = state.you;
  if (!you) return;

  const images = you.images || [];
  const sig = images.join(',');
  if (sig !== slotsSig) {
    slotsSig = sig;
    const slots = el('slots');
    slots.innerHTML = '';
    for (const imgId of images) {
      const tile = document.createElement('div');
      tile.className = 'slot filled';
      const img = document.createElement('img');
      img.src = `img/${imgId}`;
      img.alt = '';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'remove';
      rm.textContent = '✕';
      rm.setAttribute('aria-label', 'Remove image');
      rm.addEventListener('click', () => emit('removeMeme', { imgId }));
      tile.append(img, rm);
      slots.appendChild(tile);
    }
    const addTile = document.createElement('div');
    addTile.className = 'slot';
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'add';
    add.textContent = '+';
    add.setAttribute('aria-label', 'Add images');
    add.addEventListener('click', addMeme);
    addTile.appendChild(add);
    slots.appendChild(addTile);
  }

  el('slots-note').textContent = images.length
    ? `${images.length} image${images.length === 1 ? '' : 's'} added — add as many as you like`
    : 'No images yet';

  const doneBtn = el('done-btn');
  doneBtn.textContent = you.done ? "Done ✓ (tap to undo)" : 'Done';
  doneBtn.classList.toggle('primary', !you.done);

  const vip = !!you.isVip;
  el('submit-vip').classList.toggle('hidden', !vip);
  el('submit-manage').classList.toggle('hidden', !vip);

  if (vip) {
    el('tournament-btn').disabled = !state.canStartTournament;
    const notDone = state.players.filter((p) => !p.done).length;
    el('submit-vip-hint').textContent = state.canStartTournament
      ? notDone > 0
        ? `${notDone} not done yet.`
        : 'Everyone is done.'
      : 'Waiting for at least 2 images…';
    renderManage(el('submit-manage-list'));
  }
}

function renderVote() {
  const m = state.match;
  if (!m) return;

  const key = `${m.round}-${m.matchIndex}-${m.matchState}`;
  if (key !== voteKey) {
    voteKey = key;
    el('vote-img-a').src = `img/${m.a}`;
    el('vote-img-b').src = `img/${m.b}`;
  }
  el('vote-a').classList.toggle('picked', m.myVote === 'a');
  el('vote-b').classList.toggle('picked', m.myVote === 'b');

  const vip = !!state.you?.isVip;
  el('vote-vip').classList.toggle('hidden', !vip);
  if (vip) {
    el('reveal-btn').textContent = `Reveal (${m.votesCount ?? 0}/${m.votersNeeded ?? 0} voted)`;
  }
}

function renderResult() {
  const vip = !!state.you?.isVip;
  const btn = el('next-btn');
  btn.classList.toggle('hidden', !vip);
  btn.textContent = state.match?.isFinal ? 'Show the champion' : 'Next match';
}

function renderChampion() {
  const vip = !!state.you?.isVip;
  el('again-btn').classList.toggle('hidden', !vip);
  el('newgame-btn').classList.toggle('hidden', !vip);
}

function renderMiniGrid(container, mode) {
  container.innerHTML = '';
  for (const p of state.players) {
    const item = document.createElement('div');
    item.className = 'mini' + (p.connected ? '' : ' offline');
    item.appendChild(avatarEl(p, 'avatar-preview small'));

    const name = document.createElement('div');
    name.className = 'mini-name';
    name.textContent = p.name;
    item.appendChild(name);

    const badge = document.createElement('div');
    badge.className = 'badge';
    if (mode === 'lobby') {
      badge.textContent = p.isVip ? '★ VIP' : '';
    } else {
      badge.textContent = `${p.imageCount} image${p.imageCount === 1 ? '' : 's'}${p.done ? ' ✓' : ''}`;
      if (p.done) badge.classList.add('done');
    }
    item.appendChild(badge);
    container.appendChild(item);
  }
}

function renderManage(container) {
  container.innerHTML = '';
  const others = state.players.filter((p) => p.id !== myId);
  if (!others.length) {
    const empty = document.createElement('div');
    empty.className = 'hint';
    empty.textContent = 'Nobody else here yet.';
    container.appendChild(empty);
    return;
  }
  for (const p of others) {
    const row = document.createElement('div');
    row.className = 'manage-row';
    row.appendChild(avatarEl(p, 'avatar-preview small'));

    const name = document.createElement('div');
    name.className = 'mini-name';
    name.textContent = p.name;
    row.appendChild(name);

    if (!p.isVip) {
      const give = document.createElement('button');
      give.type = 'button';
      give.className = 'btn tiny ghost';
      give.textContent = 'Make VIP';
      give.addEventListener('click', () => emit('giveVip', { playerId: p.id }));
      row.appendChild(give);
    }

    const kick = document.createElement('button');
    kick.type = 'button';
    kick.className = 'btn tiny danger';
    kick.textContent = 'Kick';
    kick.addEventListener('click', () => {
      if (window.confirm(`Remove ${p.name} from the game?`)) emit('kick', { playerId: p.id });
    });
    row.appendChild(kick);

    container.appendChild(row);
  }
}

// ─────────────────────────────── start ───────────────────────────────

init();
