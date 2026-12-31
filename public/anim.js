// Random entrance animations, played once per key.
//
// The host re-renders on every state snapshot, so an animation must not replay
// just because a vote count changed. `reset(key)` starts a new "animation era"
// (one match, one phase, one champion); `entrance(el, name)` plays at most once
// per element name within that era.

const KINDS = ['left', 'right', 'drop', 'rise', 'zoom', 'spin', 'flip'];

let era = null;
const played = new Set();

export function reset(key) {
  if (key === era) return false;
  era = key;
  played.clear();
  return true;
}

export function entrance(el, name) {
  if (!el || played.has(name)) return;
  played.add(name);

  const kind = KINDS[Math.floor(Math.random() * KINDS.length)];
  const cls = `enter-${kind}`;
  el.classList.add('enter', cls);

  const cleanup = () => {
    el.classList.remove('enter', cls);
    clearTimeout(timer);
  };
  const timer = setTimeout(cleanup, 900);
  el.addEventListener('animationend', cleanup, { once: true });
}
