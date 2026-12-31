// Shared square cropper (§3). Output is always a 512×512 JPEG, which also
// strips EXIF (including GPS) and keeps uploads small for phones on cellular.

const OUT = 512;
const MAX_WORK = 2048;
const QUALITY = 0.85;

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, revoke: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That file could not be opened as an image.'));
    };
    img.src = url;
  });
}

/** Decode (with EXIF rotation) and downscale huge photos to a 2048px working copy. */
async function makeSource(file) {
  let drawable = null;
  let revoke = () => {};

  try {
    drawable = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    try {
      drawable = await createImageBitmap(file);
    } catch {
      const loaded = await loadImageElement(file);
      drawable = loaded.img;
      revoke = loaded.revoke;
    }
  }

  const w = drawable.width || drawable.naturalWidth || 0;
  const h = drawable.height || drawable.naturalHeight || 0;
  if (!w || !h) {
    revoke();
    drawable.close?.();
    throw new Error('That file could not be opened as an image.');
  }

  const close = () => {
    revoke();
    drawable.close?.();
  };

  if (Math.max(w, h) <= MAX_WORK) return { drawable, w, h, close };

  const k = MAX_WORK / Math.max(w, h);
  const cw = Math.round(w * k);
  const ch = Math.round(h * k);
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(drawable, 0, 0, cw, ch);
  close();
  return { drawable: canvas, w: cw, h: ch, close: () => {} };
}

/**
 * No UI: turn a File into a 512×512 JPEG with the whole image inside and white
 * padding around it ("fit whole image"). Used for batch uploads.
 */
export async function autoSquare(file) {
  const source = await makeSource(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = OUT;
    canvas.height = OUT;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, OUT, OUT);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const scale = Math.min(OUT / source.w, OUT / source.h);
    const w = source.w * scale;
    const h = source.h * scale;
    ctx.drawImage(source.drawable, (OUT - w) / 2, (OUT - h) / 2, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
    if (!blob) throw new Error('Could not process that image.');
    return blob;
  } finally {
    source.close();
  }
}

/**
 * Open the cropper for a File. Resolves with a JPEG Blob, or null if the
 * player cancelled.
 */
export async function cropFile(file, { title = 'Crop photo' } = {}) {
  let source;
  try {
    source = await makeSource(file);
  } catch (err) {
    window.alert(err.message || 'That file could not be opened as an image.');
    return null;
  }

  const { drawable, w, h } = source;

  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'crop-overlay';
    overlay.innerHTML = `
      <div class="crop-card" role="dialog" aria-modal="true">
        <div class="crop-title"></div>
        <div class="crop-stage"><canvas class="crop-canvas" width="${OUT}" height="${OUT}"></canvas></div>
        <input class="crop-zoom" type="range" min="0" max="100" step="1" value="100" aria-label="Zoom">
        <div class="crop-quick">
          <button class="btn tiny" data-fill>Fill square</button>
          <button class="btn tiny" data-fit>Fit whole image</button>
        </div>
        <div class="crop-actions">
          <button class="btn ghost" data-cancel>Cancel</button>
          <button class="btn primary" data-ok>Use photo</button>
        </div>
      </div>`;
    overlay.querySelector('.crop-title').textContent = title;
    document.body.appendChild(overlay);

    const stage = overlay.querySelector('.crop-stage');
    const canvas = overlay.querySelector('.crop-canvas');
    const slider = overlay.querySelector('.crop-zoom');
    const ctx = canvas.getContext('2d');

    const fitScale = OUT / Math.max(w, h);
    const fillScale = OUT / Math.min(w, h);
    const span = fillScale / fitScale;

    let zoom = 100;
    let scale = fillScale;
    let cx = OUT / 2;
    let cy = OUT / 2;
    let done = false;

    const scaleFor = (z) => fitScale * Math.pow(span, z / 100);
    const zoomFor = (s) => (span === 1 ? 100 : (100 * Math.log(s / fitScale)) / Math.log(span));

    function clampCenter() {
      const sw = w * scale;
      const sh = h * scale;
      cx = sw <= OUT ? OUT / 2 : clamp(cx, OUT - sw / 2, sw / 2);
      cy = sh <= OUT ? OUT / 2 : clamp(cy, OUT - sh / 2, sh / 2);
    }

    function draw() {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, OUT, OUT);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const sw = w * scale;
      const sh = h * scale;
      ctx.drawImage(drawable, cx - sw / 2, cy - sh / 2, sw, sh);
    }

    function imagePointAt(x, y) {
      return { u: w / 2 + (x - cx) / scale, v: h / 2 + (y - cy) / scale };
    }

    function setZoom(next, anchor) {
      const a = anchor || { x: OUT / 2, y: OUT / 2 };
      const ip = imagePointAt(a.x, a.y);
      zoom = clamp(next, 0, 100);
      scale = scaleFor(zoom);
      cx = a.x - (ip.u - w / 2) * scale;
      cy = a.y - (ip.v - h / 2) * scale;
      clampCenter();
      slider.value = String(Math.round(zoom));
      draw();
    }

    function pan(dx, dy) {
      cx += dx;
      cy += dy;
      clampCenter();
      draw();
    }

    function toCanvas(e) {
      const rect = canvas.getBoundingClientRect();
      const k = OUT / rect.width;
      return { x: (e.clientX - rect.left) * k, y: (e.clientY - rect.top) * k };
    }

    // ── drag + pinch
    const pointers = new Map();
    let dragFrom = null;
    let pinch = null;

    stage.addEventListener('pointerdown', (e) => {
      stage.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, toCanvas(e));
      if (pointers.size === 1) {
        dragFrom = toCanvas(e);
      } else if (pointers.size === 2) {
        const [p1, p2] = [...pointers.values()];
        pinch = {
          dist: Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1,
          zoom,
        };
      }
    });

    stage.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      const p = toCanvas(e);
      pointers.set(e.pointerId, p);

      if (pointers.size === 1 && dragFrom) {
        pan(p.x - dragFrom.x, p.y - dragFrom.y);
        dragFrom = p;
      } else if (pointers.size >= 2 && pinch && span !== 1) {
        const [p1, p2] = [...pointers.values()];
        const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1;
        const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
        const nextScale = scaleFor(pinch.zoom) * (dist / pinch.dist);
        setZoom(zoomFor(clamp(nextScale, fitScale, fillScale)), mid);
      }
    });

    const release = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size === 1) {
        dragFrom = [...pointers.values()][0];
        pinch = null;
      } else if (pointers.size === 0) {
        dragFrom = null;
        pinch = null;
      }
    };
    stage.addEventListener('pointerup', release);
    stage.addEventListener('pointercancel', release);

    slider.addEventListener('input', () => setZoom(Number(slider.value)));

    overlay.querySelector('[data-fill]').addEventListener('click', () => setZoom(100));
    overlay.querySelector('[data-fit]').addEventListener('click', () => setZoom(0));

    // double-tap / double-click toggles fill ↔ fit
    stage.addEventListener('dblclick', () => setZoom(zoom > 50 ? 0 : 100));

    function cleanup() {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      source.close();
    }

    function cancel() {
      if (done) return;
      done = true;
      cleanup();
      resolve(null);
    }

    function accept() {
      if (done) return;
      done = true;
      draw();
      canvas.toBlob(
        (blob) => {
          cleanup();
          resolve(blob);
        },
        'image/jpeg',
        QUALITY,
      );
    }

    function onKey(e) {
      if (e.key === 'Escape') cancel();
    }

    overlay.querySelector('[data-cancel]').addEventListener('click', cancel);
    overlay.querySelector('[data-ok]').addEventListener('click', accept);
    document.addEventListener('keydown', onKey);

    scale = scaleFor(zoom);
    clampCenter();
    draw();
  });
}
