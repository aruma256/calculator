import type { Chip } from './chip.ts';
import { KEYS, OPS } from './microcode.ts';
import { Simulator } from './simulator.ts';

/** クロック半周期(ゲート遅延)。最長経路より長くする。tests で余裕を検証している */
export const HALF_PERIOD = 60;
/** 「実速」でのクロック周波数 */
export const REAL_HZ = 24000;

const SEG_CHARS: Record<string, string> = {
  '1111110': '0', '0110000': '1', '1101101': '2', '1111001': '3', '0110011': '4',
  '1011011': '5', '1011111': '6', '1110010': '7', '1111111': '8', '1111011': '9', '0000000': '',
};

/**
 * 電池・水晶・指の役。チップの外側にあるもの(クロック、電源投入リセット、
 * キーを押す指)だけを担当し、計算には一切関わらない。
 */
export class Machine {
  chip: Chip;
  sim: Simulator;
  private nextEdge = HALF_PERIOD;
  private level = 0;
  cycles = 0;
  /** 次に押すキー */
  readonly queue: string[] = [];
  private finger: { net: number; key: string } | null = null;
  /** 画面側で実際に押さえ続けているキー */
  held = new Set<string>();
  private scanFrom: number;
  private idleAt: number;
  private releaseAt: number;
  onKey?: (key: string, down: boolean) => void;
  /** 落ち着くまでにかかった最大の時間(検証用) */
  worst = 0;
  private lastEdge = 0;
  /** この番地の命令に来たら onBreak を呼んで止まる */
  breakAt: number | null = null;
  onBreak?: () => void;

  constructor(chip: Chip, random?: () => number) {
    this.chip = chip;
    this.sim = new Simulator(chip.gates, random);
    this.idleAt = chip.labels.get('idle')!;
    this.scanFrom = this.idleAt + 2;
    this.releaseAt = chip.labels.get('release')!;
  }

  bits(nets: number[]) { return nets.reduce((v, n, i) => v | (this.sim.val[n] << i), 0); }
  get pc() { return this.bits(this.chip.probe.pc); }
  get idle() { const p = this.pc; return p >= this.idleAt && p < this.scanFrom && this.booted; }
  get booted() { return this.cycles > 40; }
  get busy() { return this.queue.length > 0 || this.finger !== null || !this.idle; }

  /** 押したいキーがあるのに、チップがまだ前の処理をしている */
  get waiting() { return this.queue.length > 0; }

  press(key: string) { this.queue.push(key); }

  private keyNet(key: string) {
    for (let r = 0; r < KEYS.length; r++) {
      const c = KEYS[r].indexOf(key);
      if (c >= 0) return this.chip.keys[r][c];
    }
    throw new Error(`キー ${key} は無い`);
  }

  /** 指: 待機中に押し、チップが読み取り終えて「離すの待ち」になったら離す */
  private moveFinger() {
    if (this.finger) {
      const pc = this.pc;
      if ((pc === this.releaseAt || pc === this.releaseAt + 1) && !this.held.has(this.finger.key)) {
        this.sim.set(this.finger.net, 0);
        this.onKey?.(this.finger.key, false);
        this.finger = null;
      }
    } else if (this.queue.length && this.idle) {
      const key = this.queue.shift()!;
      this.finger = { net: this.keyNet(key), key };
      this.sim.set(this.finger.net, 1);
      this.onKey?.(key, true);
    }
  }

  private edge() {
    this.level ^= 1;
    this.sim.set(this.chip.clk, this.level);
    this.nextEdge += HALF_PERIOD;
    this.lastEdge = this.sim.time;
    if (this.level) {
      this.cycles++;
    } else {
      // リセットは電源投入から 20 クロックで解除(コンデンサの充電に相当)
      if (this.cycles === 20) this.sim.set(this.chip.resetN, 1);
      this.moveFinger();
    }
  }

  /**
   * ゲート遅延 ticks 個ぶん進める。deadline(ms) を過ぎたら中断。
   * skipQuiet: 何も変化していない待ち時間を数えない(スロー再生用)
   * untilRead: 待っていたキーを全部押し終えたら、そこで止まる(早送り用)
   */
  advance(ticks: number, deadline = Infinity, skipQuiet = false, untilRead = false) {
    let end = this.sim.time + ticks;
    let k = 0;
    while (this.sim.time < end) {
      if (this.sim.time >= this.nextEdge) {
        this.edge();
        if (this.breakAt !== null && !this.level && this.pc === this.breakAt) {
          this.breakAt = null;
          this.onBreak?.();
          return true;
        }
        if (untilRead && !this.waiting) return true;
        if ((++k & 15) === 0 && performance.now() > deadline) return false;
      }
      if (this.sim.quiet) {
        if (skipQuiet) end += this.nextEdge - this.sim.time;
        this.sim.time = Math.min(end, this.nextEdge);
      } else {
        this.sim.tick();
        if (this.sim.quiet) this.worst = Math.max(this.worst, this.sim.time - this.lastEdge);
      }
    }
    return true;
  }

  /** 表示の読み取り。レジスタではなく LCD のセグメント線だけを見る */
  readDisplay(): string {
    const { segs, dps, marks } = this.chip;
    const v = this.sim.val;
    let s = '';
    for (let i = 7; i >= 0; i--) {
      s += SEG_CHARS[segs[i].map((n) => v[n]).join('')] ?? '?';
      if (v[dps[i]]) s += '.';
    }
    return (v[marks.err] ? 'E' : '') + (v[marks.minus] ? '-' : '') + s;
  }

  regDigits(r: string) { return this.chip.probe.regs[r].map((d) => this.bits(d)); }
  get instruction() { return this.chip.words[this.pc]; }
  get opName() { return OPS[this.bits(this.chip.probe.ir) >> 11]; }
}
