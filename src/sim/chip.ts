import { Builder, type Gate, type Net } from './netlist.ts';
import { assemble, ADDR_BITS, DIGITS, FIELDS, FLAGS, KEYS, REGS, WORD_BITS, type Word } from './microcode.ts';

export const ROM_BANK = 104;
/** レジスタ 1 ビットぶんの幅(FF 6 個 + 読み出し AND 2 個) */
export const REG_CELL = 8;

export interface Chip {
  gates: Gate[];
  words: Word[];
  labels: Map<string, number>;
  clk: Net;
  resetN: Net;
  /** [行][列] のキー入力端子 */
  keys: Net[][];
  /** [桁0-7][a..g] */
  segs: Net[][];
  dps: Net[];
  marks: { minus: Net; mem: Net; err: Net; add: Net; sub: Net; mul: Net; div: Net };
  /** 観測用 (表示パネルが読むだけ) */
  probe: { regs: Record<string, Net[][]>; pc: Net[]; flags: Record<string, Net>; carry: Net; digit: Net[]; ir: Net[] };
  cols: Net[];
  rowBars: Net[];
  switches: Net[][];
  bitLines: Net[][];
  wordLines: Net[];
}

export function buildChip(): Chip {
  const b = new Builder();
  const { words, labels } = assemble();
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);

  const clk = b.block('TIMING', () => b.input('クロック発振器 CLK'));
  const resetN = b.block('TIMING', () => b.input('電源投入リセット'));
  const keyIn = b.block('KEYPAD', () => KEYS.map((r) => r.map((k) => b.input(`キー ${k}`))));

  // ---- 配線の予約 --------------------------------------------------------
  const ir = range(WORD_BITS).map(() => b.later());
  const D = range(DIGITS).map(() => b.later());
  const result = range(4).map(() => b.later());
  const carryQ = b.later();

  // クロックゲーティング: enN が 0 の間だけクロックを通す
  const gated = (enN: Net, name: string) => b.gate('OR', [clk, enN], `${name} クロックゲート`);

  // ---- タイミング: 13 桁を順番に指すリングカウンタ -------------------------
  b.block('TIMING', () => {
    const c = b.buf(clk, 'クロックバッファ');
    const d0 = b.nor(D.slice(0, DIGITS - 1), '桁リング 先頭');
    let prev = d0;
    range(DIGITS).forEach((i) => {
      const { q } = b.dff(prev, c, `桁タイミング D${i}`);
      b.bind(D[i], q);
      prev = q;
    });
  });
  const last = D[DIGITS - 1];

  // ---- 命令デコーダ -------------------------------------------------------
  const dec = b.block('DECODE', () => {
    const decode = (bits: Net[], codes: number[], name: string, label: (i: number) => string, en: Net[] = []) =>
      codes.map((v) => b.and([...bits.map((x, i) => ((v >> i) & 1 ? x : b.not(x, `${name}${i} 反転`))), ...en], `${name} ${label(v)}`));
    const irn = (i: number) => b.not(ir[i], `IR${i} 反転`);
    const opNames = ['ADD', 'SUB', 'CMP', 'MOV', 'SHL', 'SHR', 'FLG', 'KEY', 'JMP', 'JC', 'JNC', 'CALL', 'RET'];
    const op = decode(ir.slice(11, 15), range(13), '命令', (i) => opNames[i]);
    const f = decode(ir.slice(8, 11), range(8), '桁範囲', (i) => FIELDS[i]);
    const ra = decode(ir.slice(5, 8), range(5), '左オペランド', (i) => REGS[i]);
    const rb = decode(ir.slice(0, 3), range(5), '右オペランド', (i) => REGS[i]);
    const low = decode(ir.slice(0, 3), range(8), '番号', String);
    const [ADD, SUB, CMP, MOV, SHL, SHR, FLG, KEY, JMP, JC, JNC, CALL, RET] = op;
    const [fM, fE, fS, fA, fL, fH, fG, fZ] = f;
    const mant = b.nor([D[10], D[11], D[12]], '仮数の桁');
    const mask = b.or([
      b.and([fM, mant], '範囲 M'),
      b.and([fE, b.or([D[10], D[11]], '桁 10-11')], '範囲 E'),
      b.and([fS, D[12]], '範囲 S'), fA,
      b.and([fL, D[0]], '範囲 L'), b.and([fH, D[7]], '範囲 H'),
      b.and([fG, b.or([D[8], D[9]], '桁 8-9')], '範囲 G'), b.and([fZ, D[11]], '範囲 Z'),
    ], '桁マスク');
    const first = b.or([
      b.and([b.or([fM, fA, fL], '桁 0 始まり'), D[0]], '先頭 D0'),
      b.and([fE, D[10]], '先頭 D10'), b.and([fS, D[12]], '先頭 D12'), b.and([fH, D[7]], '先頭 D7'),
      b.and([fG, D[8]], '先頭 D8'), b.and([fZ, D[11]], '先頭 D11'),
    ], '範囲の先頭桁');
    const arith = b.or([ADD, SUB, CMP, MOV], '算術命令');
    const sub = b.or([SUB, CMP], '減算モード');
    const write = b.or([ADD, SUB, MOV, SHL, SHR], '書き込み命令');
    const imm = ir[4];
    const nD9 = b.not(D[9], 'D9 反転');
    const useA = b.or([ADD, SUB, CMP, b.and([SHR, nD9], '右シフト中')], '左入力を使う');
    const useDL = b.or([
      b.and([SHL, b.or([b.not(D[0], 'D0 反転'), imm], '左シフト継続')], '左シフト入力'),
      b.and([SHR, D[9], imm], '右シフト連結'),
    ], '桁ラッチを使う');
    const useB = b.and([arith, irn(4)], '右入力を使う');
    const useImm = b.and([arith, imm, first], '定数を使う');
    const dlEnN = b.nor([b.and([SHL, mask], '桁ラッチ 左'), b.and([SHR, irn(4), D[0]], '桁ラッチ 右')], '桁ラッチ書込み');
    const test = b.and([FLG, ir[10]], 'フラグ検査');
    const cEnN = b.nor([b.and([arith, mask], '桁上げ更新'), test, KEY], 'C 書込み');
    const readSel = range(DIGITS).map((i) =>
      i === 0 ? b.and([D[0], b.not(SHR, 'SHR 反転')], '読出し桁 0')
        : b.sel([[b.not(SHR, 'SHR 反転'), D[i]], [SHR, D[i - 1]]], `読出し桁 ${i}`));
    return { ra, rb, low, FLG, KEY, JMP, JC, JNC, CALL, RET, SHL, SHR, arith, sub, write, mask, first, useA, useDL, useB, useImm, dlEnN, cEnN, test, readSel };
  });

  // ---- レジスタ 5 本 ------------------------------------------------------
  const regs: Record<string, Net[][]> = {};
  const portA: Net[][] = [];
  const portB: Net[][] = [];
  [...REGS].forEach((r, ri) => {
    b.block(`REG_${r}`, () => {
      const enC = range(DIGITS).map((i) => {
        b.at(4, i * REG_CELL + 2);
        const enN = b.nand([dec.mask, D[i], b.and([dec.write, dec.ra[ri]], `${r} 桁${i} 書込み`)], `${r} 桁${i} 書込み許可`);
        return gated(enN, `${r} 桁${i}`);
      });
      const q: Net[][] = range(DIGITS).map(() => []);
      const outA: Net[] = [], outB: Net[] = [];
      for (let bit = 0; bit < 4; bit++) {
        const as: Net[] = [], bs: Net[] = [];
        for (let i = 0; i < DIGITS; i++) {
          b.at(bit, i * REG_CELL);
          q[i][bit] = b.dff(result[bit], enC[i], `${r} 桁${i} bit${bit}`).q;
          as.push(b.gate('AND', [q[i][bit], dec.readSel[i]], `${r} 桁${i} bit${bit} 読出し A`));
          bs.push(b.gate('AND', [q[i][bit], D[i]], `${r} 桁${i} bit${bit} 読出し B`));
        }
        b.at(bit, DIGITS * REG_CELL);
        const a = b.or(as, `${r} bit${bit} 読出し A まとめ`);
        const bb = b.or(bs, `${r} bit${bit} 読出し B まとめ`);
        b.at(4, DIGITS * REG_CELL + bit * 2 + 1);
        outA.push(b.gate('AND', [a, dec.ra[ri]], `${r} → 左バス bit${bit}`));
        outB.push(b.gate('AND', [bb, dec.rb[ri]], `${r} → 右バス bit${bit}`));
      }
      b.auto();
      regs[r] = q;
      portA.push(outA);
      portB.push(outB);
    });
  });

  // ---- BCD 加減算器 -------------------------------------------------------
  const alu = b.block('ALU', () => {
    const busA = range(4).map((i) => b.or(portA.map((p) => p[i]), `左バス bit${i}`));
    const busB = range(4).map((i) => b.or(portB.map((p) => p[i]), `右バス bit${i}`));
    const dlClk = gated(dec.dlEnN, '桁ラッチ');
    const dl = range(4).map((i) => b.dff(b.sel([[dec.SHL, busA[i]], [dec.SHR, busB[i]]], `桁ラッチ入力 bit${i}`), dlClk, `桁ラッチ bit${i}`).q);
    const x = range(4).map((i) => b.sel([[dec.useA, busA[i]], [dec.useDL, dl[i]]], `加算器 左入力 bit${i}`));
    const y = range(4).map((i) => b.sel([[dec.useB, busB[i]], [dec.useImm, ir[i]]], `加算器 右入力 bit${i}`));
    // 9 の補数: 9-y (引き算を足し算にする)
    const nsub = b.not(dec.sub, '減算 反転');
    const c0 = b.xor(y[0], dec.sub, '9 の補数 bit0');
    const c1 = y[1];
    const c2 = b.xor(y[2], b.and([dec.sub, y[1]], '9 の補数'), '9 の補数 bit2');
    const c3 = b.sel([[nsub, y[3]], [dec.sub, b.nor([y[1], y[2], y[3]], '9 の補数')]], '9 の補数 bit3');
    const yy = [c0, c1, c2, c3];
    const cin = b.xor(b.and([carryQ, dec.arith, b.not(dec.first, '先頭桁 反転')], '前の桁からの桁上げ'), dec.sub, '桁上げ入力');
    const fa = (p: Net, q: Net, c: Net, n: string) => {
      const h = b.xor(p, q, `${n} 半加算`);
      return { s: b.xor(h, c, `${n} 和`), c: b.or([b.and([p, q], `${n} 桁上げ`), b.and([h, c], `${n} 桁上げ`)], `${n} 桁上げ出力`) };
    };
    let c = cin;
    const s = range(4).map((i) => { const r = fa(x[i], yy[i], c, `全加算器 ${i}`); c = r.c; return r.s; });
    const over = b.or([c, b.and([s[3], b.or([s[2], s[1]], '10 以上?')], '10 以上')], '10 進桁上げ');
    // 10 以上なら 6 を足して 10 進に直す
    const k1 = b.and([s[1], over], '10 進補正 桁上げ1');
    const h2 = b.xor(s[2], over, '10 進補正 半加算2');
    const k2 = b.or([b.and([s[2], over], '10 進補正'), b.and([h2, k1], '10 進補正')], '10 進補正 桁上げ2');
    const out = [b.buf(s[0], '結果 bit0'), b.xor(s[1], over, '結果 bit1'), b.xor(h2, k1, '結果 bit2'), b.xor(s[3], k2, '結果 bit3')];
    out.forEach((n, i) => b.bind(result[i], n));
    return { carry: b.xor(over, dec.sub, '桁上げ / 借り') };
  });

  // ---- キー入力 -----------------------------------------------------------
  const key = b.block('KEYIO', () => {
    const cols = range(5).map((c) => {
      const bits = [5, 6, 7].map((i, k) => ((c >> k) & 1 ? ir[i] : b.not(ir[i], `IR${i} 反転`)));
      return b.buf(b.and([dec.KEY, b.or([ir[10], b.and(bits, `キー列 ${c} 選択`)], `キー列 ${c}`)], `キー列 ${c} 駆動`), `キー列 ${c} 出力パッド`);
    });
    return { cols };
  });
  const matrix = b.block('KEYPAD', () => {
    const switches = KEYS.map((r, ri) => r.map((k, ci) => b.gate('SW', [key.cols[ci], keyIn[ri][ci]], `キー ${k} の接点`)));
    const rowBars = switches.map((r, ri) => b.gate('BAR', r, `キー行 ${ri} の線`));
    return { switches, rowBars };
  });
  const keyHit = b.block('KEYIO', () => {
    const rows = matrix.rowBars.map((r, i) => b.buf(r, `キー行 ${i} 入力パッド`));
    return b.or(rows.map((r, i) => b.and([r, b.or([ir[10], dec.low[i]], `キー行 ${i} 選択`)], `キー行 ${i} 検出`)), 'キー検出');
  });

  // ---- フラグ -------------------------------------------------------------
  const flags: Record<string, Net> = {};
  b.block('FLAGS', () => {
    const wr = b.and([dec.FLG, b.not(ir[10], 'IR10 反転'), last], 'フラグ書込み');
    const qs = FLAGS.map((f, i) => {
      const c = gated(b.nand([wr, dec.low[i]], `フラグ ${f} 書込み許可`), `フラグ ${f}`);
      return (flags[f] = b.dff(ir[9], c, `フラグ ${f}`).q);
    });
    const hit = b.or(qs.map((q, i) => b.and([q, dec.low[i]], `フラグ ${FLAGS[i]} 検査`)), 'フラグ検査結果');
    const c = gated(dec.cEnN, '条件フラグ C');
    b.bind(carryQ, b.dff(b.sel([[dec.arith, alu.carry], [dec.test, hit], [dec.KEY, keyHit]], 'C 入力'), c, '条件フラグ C').q);
  });

  // ---- プログラムカウンタ ---------------------------------------------------
  const pc = b.block('PC', () => {
    const q = range(ADDR_BITS).map(() => b.later());
    const pcClk = gated(b.not(last, 'D12 反転'), 'PC');
    const retClk = gated(b.nand([dec.CALL, last], '戻り番地 書込み許可'), '戻り番地');
    const take = b.or([dec.JMP, dec.CALL, b.and([dec.JC, carryQ], 'C なら分岐'), b.and([dec.JNC, b.not(carryQ, 'C 反転')], 'C でなければ分岐')], '分岐する');
    const inc = b.nor([take, dec.RET], '次の番地へ');
    let c: Net | undefined;
    range(ADDR_BITS).forEach((i) => {
      const plus = c === undefined ? b.not(q[i], 'PC+1 bit0') : b.xor(q[i], c, `PC+1 bit${i}`);
      if (i < ADDR_BITS - 1) c = c === undefined ? q[i] : b.and([q[i], c], `PC+1 桁上げ${i}`);
      const ret = b.dff(plus, retClk, `戻り番地 bit${i}`).q;
      const d = b.sel([[inc, plus], [take, ir[i]], [dec.RET, ret]], `次の PC bit${i}`);
      b.bind(q[i], b.dff(d, pcClk, `PC bit${i}`, resetN).q);
    });
    return q;
  });

  // ---- マスク ROM ---------------------------------------------------------
  const rom = b.block('ROM', () => {
    const pre = [0, 3, 6].map((o) => range(8).map((v) =>
      b.and(range(3).map((k) => ((v >> k) & 1 ? pc[o + k] : b.not(pc[o + k], `PC${o + k} 反転`))), `番地デコード ${o}-${o + 2} = ${v}`)));
    const wordLines = words.map((w) => b.gate('AND', [pre[0][w.addr & 7], pre[1][(w.addr >> 3) & 7], pre[2][w.addr >> 6]], `ROM ${w.addr} 番地: ${w.text}`));
    const bitLines: Net[][] = [];
    for (let s = 0; s < words.length; s += ROM_BANK) {
      bitLines.push(range(WORD_BITS).map((bit) =>
        b.gate('BAR', words.slice(s, s + ROM_BANK).filter((w) => (w.bits >> bit) & 1).map((w) => wordLines[w.addr]), `ROM ビット線 ${bit} (バンク ${s / ROM_BANK})`)));
    }
    range(WORD_BITS).forEach((bit) => {
      const lines = bitLines.map((l) => l[bit]).filter((n) => b.gates[n].inputs.length);
      b.bind(ir[bit], b.gate('OR', lines, `命令 IR${bit}`));
    });
    return { wordLines, bitLines };
  });

  // ---- 表示ドライバ --------------------------------------------------------
  const X = regs.X;
  const disp = b.block('DISPLAY', () => {
    const e = X[10];
    const dps = range(8).map((i) => b.buf(b.and(range(4).map((k) => ((i >> k) & 1 ? e[k] : b.not(e[k], '小数点位置 反転'))), `小数点 桁${i}`), `小数点 桁${i} 出力`));
    const segs: Net[][] = [];
    let show: Net | undefined;
    for (let i = 7; i >= 0; i--) {
      const q = X[i];
      const nz = b.or(q, `桁${i} は 0 以外?`);
      show = b.or(show === undefined ? [nz, dps[i]] : [show, nz, dps[i]], `桁${i} を表示する`);
      const blank = b.not(show, `桁${i} を消灯`);
      const is = new Map([0, 1, 2, 3, 4, 5, 6, 7, 9].map((v) => [v, b.and(range(4).map((k) => ((v >> k) & 1 ? q[k] : b.not(q[k], `桁${i} bit${k} 反転`))), `桁${i} = ${v}?`)]));
      // 各セグメントが「消える」数字
      const off = [[1, 4], [5, 6], [2], [1, 4, 7], [1, 3, 4, 5, 7, 9], [1, 2, 3], [0, 1, 7]];
      segs[i] = off.map((o, s) => b.nor([...o.map((v) => is.get(v)!), blank], `桁${i} セグメント ${'abcdefg'[s]}`));
    }
    const pnd = flags.PND, o0 = flags.OP0, o1 = flags.OP1;
    const n0 = b.not(o0, 'OP0 反転'), n1 = b.not(o1, 'OP1 反転');
    const marks = {
      minus: b.buf(X[12][0], 'マイナス表示'), mem: b.buf(flags.MEM, 'M 表示'), err: b.buf(flags.ERR, 'E 表示'),
      add: b.and([pnd, n1, n0], '＋ 表示'), sub: b.and([pnd, n1, o0], '− 表示'),
      mul: b.and([pnd, o1, n0], '× 表示'), div: b.and([pnd, o1, o0], '÷ 表示'),
    };
    return { dps, segs, marks };
  });

  return {
    gates: b.finish(), words, labels, clk, resetN, keys: keyIn,
    ...disp, cols: key.cols, ...matrix, ...rom,
    probe: { regs, pc: pc.map(b.resolve), flags, carry: b.resolve(carryQ), digit: D.map(b.resolve), ir: ir.map(b.resolve) },
  };
}
