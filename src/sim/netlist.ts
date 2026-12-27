/**
 * ネットリスト(部品表 + 配線表)を組み立てるための小さな HDL。
 * 1 ゲート = 1 出力なので「ネット番号 = それを駆動するゲートの番号」。
 */
export const TYPES = ['INPUT', 'BUF', 'NOT', 'AND', 'NAND', 'OR', 'NOR', 'XOR', 'SW', 'BAR'] as const;
export type GateType = (typeof TYPES)[number];
export type Net = number;

export interface Gate {
  id: number;
  type: GateType;
  inputs: Net[];
  name: string;
  block: string;
  /** ブロック内での配置ヒント(行, 列)。無ければ作った順に詰める */
  row?: number;
  col?: number;
}

const FWD = 1 << 24;

export class Builder {
  gates: Gate[] = [];
  private fwd: (Net | undefined)[] = [];
  private blockName = '';
  private pos?: { row: number; col: number };
  private cache = new Map<string, Net>();

  block<T>(name: string, fn: () => T): T {
    const prev = this.blockName;
    this.blockName = name;
    const r = fn();
    this.blockName = prev;
    return r;
  }

  /** 以降のゲートを (row, col) から右へ並べる */
  at(row: number, col: number) { this.pos = { row, col }; }
  auto() { this.pos = undefined; }

  gate(type: GateType, inputs: Net[], name: string): Net {
    const g: Gate = { id: this.gates.length, type, inputs, name, block: this.blockName };
    if (this.pos) { g.row = this.pos.row; g.col = this.pos.col++; }
    this.gates.push(g);
    return g.id;
  }

  /** まだ作っていないゲートへの配線(フィードバック用) */
  later(): Net { this.fwd.push(undefined); return FWD + this.fwd.length - 1; }
  bind(f: Net, n: Net) { this.fwd[f - FWD] = n; }

  input(name: string) { return this.gate('INPUT', [], name); }
  buf(a: Net, name: string) { return this.gate('BUF', [a], name); }
  /** 反転。同じブロック内で同じ信号の反転は 1 個の NOT を共有する */
  not(a: Net, name = '反転') {
    const key = `${this.blockName}/${a}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const n = this.gate('NOT', [a], name);
    this.cache.set(key, n);
    return n;
  }
  /** 入力が 4 本を超えるときは木に分解する(実物のゲートも入力数に限りがある) */
  private tree(leaf: 'AND' | 'OR', root: GateType, xs: Net[], name: string): Net {
    while (xs.length > 4) {
      const next: Net[] = [];
      for (let i = 0; i < xs.length; i += 4) {
        const part = xs.slice(i, i + 4);
        next.push(part.length === 1 ? part[0] : this.gate(leaf, part, name));
      }
      xs = next;
    }
    if (xs.length === 1) {
      if (root === leaf) return xs[0];
      return this.gate('NOT', xs, name);
    }
    return this.gate(root, xs, name);
  }
  and(xs: Net[], name: string) { return this.tree('AND', 'AND', xs, name); }
  nand(xs: Net[], name: string) { return this.tree('AND', 'NAND', xs, name); }
  or(xs: Net[], name: string) { return this.tree('OR', 'OR', xs, name); }
  nor(xs: Net[], name: string) { return this.tree('OR', 'NOR', xs, name); }
  xor(a: Net, b: Net, name: string) { return this.gate('XOR', [a, b], name); }
  /** AND-OR 型セレクタ: [選択, データ] の組 */
  sel(pairs: [Net, Net][], name: string) {
    return this.or(pairs.map(([s, d]) => this.gate('AND', [s, d], `${name} 選択`)), name);
  }

  /**
   * 立ち上がりエッジ型 D フリップフロップ(7474 と同じ 6 NAND 構成)。
   * 記憶は「互いの出力を入力に戻した NAND のペア」だけで起きる。
   */
  dff(d: Net, clk: Net, name: string, resetN?: Net): { q: Net; qn: Net } {
    const base = this.gates.length;
    const [n1, n2, n3, n4, q, qn] = [0, 1, 2, 3, 4, 5].map((i) => base + i);
    const r = resetN === undefined ? [] : [resetN];
    this.gate('NAND', [n4, n2], `${name} · FF 1/6 (入力ラッチ)`);
    this.gate('NAND', [n1, clk, ...r], `${name} · FF 2/6 (セット)`);
    this.gate('NAND', [n2, clk, n4], `${name} · FF 3/6 (リセット)`);
    this.gate('NAND', [n3, d, ...r], `${name} · FF 4/6 (D 入力)`);
    this.gate('NAND', [n2, qn], `${name} · FF 5/6 (Q 出力)`);
    this.gate('NAND', [n3, q, ...r], `${name} · FF 6/6 (Q̄ 出力)`);
    return { q, qn };
  }

  /** 予約した配線を、実際に駆動しているゲートの番号に直す */
  resolve = (n: Net): Net => {
    while (n >= FWD) {
      const t = this.fwd[n - FWD];
      if (t === undefined) throw new Error('未接続の配線');
      n = t;
    }
    return n;
  };

  finish(): Gate[] {
    for (const g of this.gates) g.inputs = g.inputs.map(this.resolve);
    return this.gates;
  }
}
