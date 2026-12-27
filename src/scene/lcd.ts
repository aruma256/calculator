import type { Chip } from '../sim/chip.ts';

const W = 1024, H = 300;

/** LCD。セグメント線の電圧だけを見て描く。液晶らしく応答は少し遅い */
export class Lcd {
  readonly canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private level = new Float32Array(71);
  private drawn = new Float32Array(71).fill(-1);
  private nets: number[];

  constructor(chip: Chip) {
    this.canvas.width = W; this.canvas.height = H;
    const m = chip.marks;
    this.nets = [...chip.segs.flat(), ...chip.dps, m.minus, m.mem, m.err, m.add, m.sub, m.mul, m.div];
  }

  /** 変化があって描き直したら true */
  update(val: Uint8Array, dt: number): boolean {
    let dirty = false;
    const k = 1 - Math.exp(-dt / 0.045);
    this.nets.forEach((n, i) => {
      const t = val[n];
      let v = this.level[i] + (t - this.level[i]) * k;
      if (Math.abs(v - t) < 0.02) v = t;
      this.level[i] = v;
      if (Math.abs(v - this.drawn[i]) > 0.01) dirty = true;
    });
    if (dirty) this.draw();
    return dirty;
  }

  private draw() {
    const { ctx, level } = this;
    this.drawn.set(level);
    ctx.fillStyle = '#b9c4b0';
    ctx.fillRect(0, 0, W, H);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,.16)'); g.addColorStop(0.16, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const ink = (a: number) => `rgba(22,28,24,${0.045 + a * 0.87})`; // 消灯中もうっすら見える
    const w = 72, h = 172, t = 17, pitch = 112;
    ctx.save();
    ctx.transform(1, 0, -0.09, 1, 22, 0);
    for (let d = 0; d < 8; d++) {
      const x = W - 122 - d * pitch, y = 86;
      const hz = (yy: number, a: number) => poly(ctx, ink(a), [[x + 5, yy], [x + t, yy - t / 2], [x + w - t, yy - t / 2], [x + w - 5, yy], [x + w - t, yy + t / 2], [x + t, yy + t / 2]]);
      const vt = (xx: number, y0: number, a: number) => poly(ctx, ink(a), [[xx, y0 + 5], [xx + t / 2, y0 + t], [xx + t / 2, y0 + h / 2 - t], [xx, y0 + h / 2 - 5], [xx - t / 2, y0 + h / 2 - t], [xx - t / 2, y0 + t]]);
      const s = (i: number) => level[d * 7 + i];
      hz(y, s(0)); vt(x + w, y, s(1)); vt(x + w, y + h / 2, s(2)); hz(y + h, s(3));
      vt(x, y + h / 2, s(4)); vt(x, y, s(5)); hz(y + h / 2, s(6));
      ctx.fillStyle = ink(level[56 + d]);
      ctx.beginPath(); ctx.arc(x + w + 21, y + h + 1, 9.5, 0, 7); ctx.fill();
    }
    ctx.restore();
    ctx.font = '700 40px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const mark = (s: string, x: number, y: number, i: number) => { ctx.fillStyle = ink(level[i]); ctx.fillText(s, x, y); };
    mark('M', 26, 36, 65); mark('E', 90, 36, 66);
    ['＋', '−', '×', '÷'].forEach((s, i) => mark(s, 770 + i * 58, 36, 67 + i));
    ctx.fillStyle = ink(level[64]); ctx.fillRect(14, 164, 46, 16);
  }
}

function poly(ctx: CanvasRenderingContext2D, style: string, p: number[][]) {
  ctx.fillStyle = style; ctx.beginPath();
  p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.fill();
}
