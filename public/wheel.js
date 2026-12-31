// Tiebreaker wheel (§1.5). The server already decided which slice wins; this
// only draws the wheel and animates until that slice is under the pointer.

const TAU = Math.PI * 2;
const COLORS = {
  a: ['#2563eb', '#5b8def'],
  b: ['#f97316', '#fb923c'],
};

const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const truncate = (text, max) => (text.length > max ? text.slice(0, max - 1) + '…' : text);

export class Wheel {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = canvas.width;
    this.slices = [];
    this.weights = [];
    this.rotation = -Math.PI / 2;
    this._token = 0;
    this.frame = 0;
  }

  stop() {
    this._token++;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** Start with every slice the same size. */
  setSlices(slices) {
    this.slices = slices.map((s) => ({ side: s.side, name: s.name }));
    this.weights = slices.map(() => 1);
    this.rotation = -Math.PI / 2;
    this.draw();
  }

  spans() {
    const total = this.weights.reduce((a, b) => a + b, 0) || 1;
    let acc = 0;
    return this.weights.map((w) => {
      const start = (acc / total) * TAU;
      acc += w;
      return { start, end: (acc / total) * TAU };
    });
  }

  sliceCenter(i) {
    const s = this.spans()[i];
    return s ? (s.start + s.end) / 2 : 0;
  }

  draw() {
    const { ctx, size } = this;
    const c = size / 2;
    const R = c - size * 0.075;
    ctx.clearRect(0, 0, size, size);

    const spans = this.spans();
    let lastSide = null;
    let run = 0;

    spans.forEach((span, i) => {
      const slice = this.slices[i];
      if (!slice) return;
      if (slice.side === lastSide) run++;
      else {
        run = 0;
        lastSide = slice.side;
      }
      const fill = COLORS[slice.side][run % 2];

      ctx.beginPath();
      ctx.moveTo(c, c);
      ctx.arc(c, c, R, this.rotation + span.start, this.rotation + span.end);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      const width = span.end - span.start;
      if (width > 0.1) {
        ctx.save();
        ctx.translate(c, c);
        ctx.rotate(this.rotation + (span.start + span.end) / 2);
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        const fontSize = Math.max(14, Math.min(30, size * 0.048));
        ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
        ctx.shadowBlur = 6;
        ctx.fillText(truncate(String(slice.name || ''), 12), R - 18, 0);
        ctx.restore();
      }
    });

    // hub
    ctx.beginPath();
    ctx.arc(c, c, size * 0.085, 0, TAU);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#141414';
    ctx.stroke();

    // pointer
    ctx.beginPath();
    ctx.moveTo(c, c - R - size * 0.012);
    ctx.lineTo(c - size * 0.035, c - R - size * 0.06);
    ctx.lineTo(c + size * 0.035, c - R - size * 0.06);
    ctx.closePath();
    ctx.fillStyle = '#141414';
    ctx.fill();
  }

  /** Animate from equal slices to the speed-weighted slices. */
  animateWeights(target, duration = 460) {
    const from = this.weights.slice();
    const to = target.slice();
    const token = this._token;
    const t0 = performance.now();

    return new Promise((resolve) => {
      const step = (now) => {
        if (token !== this._token) return resolve();
        const t = Math.min(1, (now - t0) / duration);
        const e = easeOut(t);
        this.weights = from.map((w, i) => w + ((to[i] ?? 1) - w) * e);
        this.draw();
        if (t < 1) this.frame = requestAnimationFrame(step);
        else {
          this.weights = to.slice();
          this.draw();
          resolve();
        }
      };
      this.frame = requestAnimationFrame(step);
    });
  }

  /** Spin and come to rest with `landing` under the pointer. */
  spinTo(landing, duration = 3600) {
    const span = this.spans()[landing];
    const center = span ? (span.start + span.end) / 2 : 0;
    const start = this.rotation;
    const target = -Math.PI / 2 - center;
    const delta = (((target - start) % TAU) + TAU) % TAU;
    const turns = 4 + Math.floor(Math.random() * 3);
    const end = start + delta + TAU * turns;
    const token = this._token;
    const t0 = performance.now();

    return new Promise((resolve) => {
      const step = (now) => {
        if (token !== this._token) return resolve();
        const t = Math.min(1, (now - t0) / duration);
        this.rotation = start + (end - start) * easeOut(t);
        this.draw();
        if (t < 1) this.frame = requestAnimationFrame(step);
        else {
          this.rotation = end;
          this.draw();
          resolve();
        }
      };
      this.frame = requestAnimationFrame(step);
    });
  }
}
