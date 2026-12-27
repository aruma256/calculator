import type { Gate, GateType } from './netlist.ts';

/** 出力 = f(High になっている入力の本数)。 */
const K = { INPUT: 0, ALL: 1, NOTALL: 2, ANY: 3, NONE: 4, ODD: 5 } as const;
const KIND: Record<GateType, number> = {
  INPUT: K.INPUT, BUF: K.ANY, NOT: K.NONE, AND: K.ALL, NAND: K.NOTALL,
  OR: K.ANY, NOR: K.NONE, XOR: K.ODD, SW: K.ALL, BAR: K.ANY,
};

/**
 * イベント駆動の論理シミュレータ。全ゲートの遅延は 1 tick。
 * 電卓のことは何も知らない。知っているのはゲートと配線だけ。
 */
export class Simulator {
  readonly n: number;
  readonly val: Uint8Array;
  /** 直近に読み出してから変化したネット(表示用) */
  readonly toggled: Uint8Array;
  private kind: Uint8Array;
  private nin: Uint16Array;
  private cnt: Uint16Array;
  private fanStart: Uint32Array;
  private fan: Uint32Array;
  private cur: Uint32Array;
  private next: Uint32Array;
  private nCur = 0;
  private touched: Uint32Array;
  private mark: Uint8Array;
  private queued: Uint8Array;
  time = 0;
  evals = 0;

  constructor(gates: Gate[], random: () => number = Math.random) {
    const n = (this.n = gates.length);
    this.val = new Uint8Array(n);
    this.toggled = new Uint8Array(n);
    this.kind = Uint8Array.from(gates, (g) => KIND[g.type]);
    this.nin = Uint16Array.from(gates, (g) => g.inputs.length);
    this.cnt = new Uint16Array(n);
    this.cur = new Uint32Array(n);
    this.next = new Uint32Array(n);
    this.touched = new Uint32Array(n);
    this.mark = new Uint8Array(n);
    this.queued = new Uint8Array(n);
    this.fanStart = new Uint32Array(n + 1);
    for (const g of gates) for (const i of g.inputs) this.fanStart[i + 1]++;
    for (let i = 0; i < n; i++) this.fanStart[i + 1] += this.fanStart[i];
    this.fan = new Uint32Array(this.fanStart[n]);
    const fill = this.fanStart.slice(0, n);
    for (const g of gates) for (const i of g.inputs) this.fan[fill[i]++] = g.id;
    this.powerOn(random);
  }

  fanout(net: number) { return this.fan.subarray(this.fanStart[net], this.fanStart[net + 1]); }

  private evalGate(g: number): number {
    const c = this.cnt[g];
    switch (this.kind[g]) {
      case K.INPUT: return this.val[g];
      case K.ALL: return c === this.nin[g] ? 1 : 0;
      case K.NOTALL: return c === this.nin[g] ? 0 : 1;
      case K.ANY: return c > 0 ? 1 : 0;
      case K.NONE: return c > 0 ? 0 : 1;
      default: return c & 1;
    }
  }

  /**
   * 電源投入。実物と同じく全ゲートがでたらめな状態から始まり、
   * 1 個ずつランダムな順で落ち着かせる(FF の初期値も毎回変わる)。
   */
  private powerOn(random: () => number) {
    const { n, val, cnt, kind } = this;
    for (let i = 0; i < n; i++) val[i] = kind[i] === K.INPUT ? 0 : random() < 0.5 ? 1 : 0;
    for (let i = 0; i < n; i++) if (val[i]) for (const s of this.fanout(i)) cnt[s]++;
    const order = Uint32Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const t = order[i]; order[i] = order[j]; order[j] = t;
    }
    for (let pass = 0, dirty = true; dirty; pass++) {
      if (pass > 2000) throw new Error('電源投入時に発振');
      dirty = false;
      for (const g of order) {
        const v = this.evalGate(g);
        if (v === val[g]) continue;
        val[g] = v;
        dirty = true;
        for (const s of this.fanout(g)) cnt[s] += v ? 1 : -1;
      }
    }
  }

  /** 外部入力(クロック・リセット・キー)を変える。反映は次の tick */
  set(net: number, v: number) {
    if (this.kind[net] !== K.INPUT) throw new Error('入力端子ではない');
    if ((this.val[net] ^ this.queued[net]) === v) return;
    if (this.queued[net]) {
      // まだ反映前の変化を取り消す
      this.queued[net] = 0;
      const i = this.cur.subarray(0, this.nCur).indexOf(net);
      this.cur[i] = this.cur[--this.nCur];
      return;
    }
    this.queued[net] = 1;
    this.cur[this.nCur++] = net;
  }

  get quiet() { return this.nCur === 0; }

  /** 1 ゲート遅延ぶん時間を進める */
  tick() {
    const { val, cnt, fan, fanStart, touched, mark, toggled, queued, kind, nin, cur, next } = this;
    this.time++;
    let nt = 0;
    for (let i = 0; i < this.nCur; i++) {
      const g = cur[i];
      const v = (val[g] ^= 1);
      queued[g] = 0;
      toggled[g] = 1;
      const d = v ? 1 : -1;
      for (let k = fanStart[g], e = fanStart[g + 1]; k < e; k++) {
        const s = fan[k];
        cnt[s] += d;
        if (!mark[s]) { mark[s] = 1; touched[nt++] = s; }
      }
    }
    this.evals += nt;
    let nn = 0;
    for (let i = 0; i < nt; i++) {
      const g = touched[i];
      mark[g] = 0;
      const c = cnt[g];
      let v: number;
      switch (kind[g]) {
        case K.ALL: v = c === nin[g] ? 1 : 0; break;
        case K.NOTALL: v = c === nin[g] ? 0 : 1; break;
        case K.ANY: v = c > 0 ? 1 : 0; break;
        case K.NONE: v = c > 0 ? 0 : 1; break;
        default: v = c & 1;
      }
      if (v !== val[g]) next[nn++] = g;
    }
    this.cur = next;
    this.next = cur;
    this.nCur = nn;
  }
}
