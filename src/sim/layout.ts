import { ROM_BANK, type Chip } from './chip.ts';
import type { Net } from './netlist.ts';

/**
 * 自動配置配線。ゲートを行に並べ、行と行のあいだの「配線チャネル」に
 * 3 層の配線(M1: 引き出し, M2: 横, M3: 縦の幹線)を通す。
 * 別のネットどうしは絶対に触れない — tests/layout.test.ts が
 * この 3D 形状だけからネットリストを復元し、回路図と一致することを確認する。
 */
export interface Seg {
  net: Net;
  a: [number, number, number];
  b: [number, number, number];
  /** 端点がどの基板に固定されているか (0: ロジック基板, 1: キー基板, 2: LCD) */
  la: number;
  lb: number;
  w: number;
}
export interface Placed { x: number; z: number; w: number; row: number; layer: number }
export interface BlockBox { name: string; x0: number; x1: number; z0: number; z1: number }
export interface Layout {
  width: number;
  depth: number;
  gates: Placed[];
  segs: Seg[];
  blocks: BlockBox[];
  /** ピン位置。outs[net], ins[gate][k] */
  outs: ([number, number, number] | undefined)[];
  ins: [number, number, number][][];
  keyPos: { x: number; z: number }[][];
  rows: { z: number; gates: number[] }[];
}

export const WIDTH = 118;
export const GATE_D = 1.5;
export const Y = { pin: 0.25, m2: 0.95, m3: 1.7, keyBoard: 6.4, colA: 5.9, colB: 5.5, bar: 6.15, lcd: 8.6 };
const PITCH = 0.085;
const MARGIN = 2;
const WIRE = 0.034;
const PIN_X: Record<number, number[]> = { 0: [], 1: [0.4], 2: [0.3, 0.7], 3: [0.2, 0.4, 0.7], 4: [0.2, 0.4, 0.6, 0.8] };
const BAR_PITCH = 0.42;

export function keyCenters(depth: number) {
  const top = depth * 0.385, h = (depth - top - 1) / 5;
  return Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) => ({ x: 11.6 + c * 23.7, z: top + h * (r + 0.5) })));
}

export function layout(chip: Chip): Layout {
  const { gates } = chip;
  const placed: Placed[] = gates.map(() => ({ x: 0, z: 0, w: 1, row: -1, layer: 0 }));
  type Row = { ids: number[]; bank?: number };
  const rows: Row[] = [];
  const blockRows = new Map<string, { x0: number; x1: number; r0: number; r1: number }>();
  const by = new Map<string, number[]>();
  gates.forEach((g) => by.set(g.block, [...(by.get(g.block) ?? []), g.id]));

  // ---- 配置 ---------------------------------------------------------------
  const newRow = (): number => rows.push({ ids: [] }) - 1;
  const put = (id: number, row: number, x: number) => {
    placed[id].x = x; placed[id].row = row; rows[row].ids.push(id);
  };
  const usable = WIDTH - MARGIN * 2;
  /** 複数ブロックを横に並べ、面積に応じて幅を分ける */
  const band = (list: { name: string; ids: number[] }[]) => {
    const gap = 2;
    const total = list.reduce((s, l) => s + l.ids.length, 0);
    const avail = usable - gap * (list.length - 1);
    const nRows = Math.ceil(total / (avail - list.length * 2));
    const r0 = rows.length;
    for (let i = 0; i < nRows; i++) newRow();
    let x = MARGIN;
    list.forEach((l) => {
      const cols = Math.ceil(l.ids.length / nRows);
      const w = (avail * l.ids.length) / total;
      const step = Math.max(1, Math.floor(w / cols));
      l.ids.forEach((id, i) => {
        const c = Math.floor(i / nRows), r = c % 2 ? nRows - 1 - (i % nRows) : i % nRows;
        put(id, r0 + r, x + c * step); // 整数グリッド: 向かい合うピンの x が重ならない
      });
      blockRows.set(l.name, { x0: x, x1: x + cols * step, r0, r1: r0 + nRows - 1 });
      x += Math.max(Math.round(w), cols * step) + gap;
    });
  };
  const blk = (name: string) => ({ name, ids: by.get(name)! });

  band([blk('DISPLAY')]);
  for (const r of ['X', 'Y', 'W', 'T', 'M']) {
    const name = `REG_${r}`, r0 = rows.length;
    for (let i = 0; i < 5; i++) newRow();
    for (const id of by.get(name)!) put(id, r0 + gates[id].row!, MARGIN + gates[id].col!);
    blockRows.set(name, { x0: MARGIN, x1: MARGIN + 114, r0, r1: r0 + 4 });
  }
  band([blk('ALU'), blk('FLAGS')]);
  band([blk('KEYIO'), blk('TIMING')]);
  // キー基板へ上がるパッドは x が全部違う位置に置く(上の層で線が重ならないように)
  const pads = [...chip.cols, ...chip.rowBars.map((n) => gates.find((g) => g.inputs.includes(n))!.id)];
  const taken = new Set<number>();
  for (const id of pads) {
    const a = placed[id];
    if (taken.has(a.x)) {
      const other = by.get('KEYIO')!.find((o) => !pads.includes(o) && !taken.has(placed[o].x) && !pads.some((q) => placed[q].x === placed[o].x))!;
      const b = placed[other];
      const ra = rows[a.row].ids, rb = rows[b.row].ids;
      ra[ra.indexOf(id)] = other;
      rb[rb.indexOf(other)] = id;
      placed[id] = b;
      placed[other] = a;
    }
    taken.add(placed[id].x);
  }
  band([blk('DECODE')]);
  const wordSet = new Set(chip.wordLines), barSet = new Set(chip.bitLines.flat());
  band([blk('PC'), { name: 'ROM_DEC', ids: by.get('ROM')!.filter((i) => !wordSet.has(i) && !barSet.has(i)) }]);
  const romR0 = rows.length;
  chip.bitLines.forEach((_, bank) => {
    const r = newRow();
    rows[r].bank = bank;
    chip.wordLines.slice(bank * ROM_BANK, (bank + 1) * ROM_BANK).forEach((id, i) => put(id, r, MARGIN + i));
  });
  blockRows.set('ROM', { x0: MARGIN, x1: MARGIN + 112, r0: romR0, r1: rows.length - 1 });
  rows.forEach((r) => r.ids.sort((a, b) => placed[a].x - placed[b].x));

  // ---- ピン ---------------------------------------------------------------
  // チャネル c は行 c のすぐ北。出力は北側、入力は南側(チャネル row+1)に出る
  interface Pin { x: number; ch: number; north: boolean; gate: number; k: number }
  const pins: Pin[][] = gates.map(() => []);
  const custom = new Set<Net>([...chip.wordLines, ...chip.cols, ...chip.rowBars, ...chip.switches.flat(), ...chip.keys.flat()]);
  const nb = chip.bitLines[0].length;
  const barEnd = (bit: number) => MARGIN + ROM_BANK + 1 + bit * 0.5;
  for (const g of gates) {
    const p = placed[g.id];
    if (p.row >= 0) {
      if (!custom.has(g.id)) pins[g.id].push({ x: p.x + 0.5, ch: p.row, north: false, gate: g.id, k: -1 });
      g.inputs.forEach((n, k) => {
        if (!custom.has(n)) pins[n].push({ x: p.x + PIN_X[g.inputs.length][k], ch: p.row + 1, north: true, gate: g.id, k });
      });
    }
  }
  chip.bitLines.forEach((l, bank) => l.forEach((id, bit) => {
    if (gates[id].inputs.length) pins[id].push({ x: barEnd(bit), ch: romR0 + bank, north: false, gate: id, k: -1 });
  }));

  // ---- 幹線 (M3) の割り当て --------------------------------------------------
  const slots: [number, number][][] = Array.from({ length: WIDTH * 10 }, () => []);
  const trunkX: (number | undefined)[] = [];
  const spans = pins.map((ps, net) => {
    const cs = ps.map((p) => p.ch);
    return { net, lo: Math.min(...cs), hi: Math.max(...cs), ps };
  }).filter((s) => s.ps.length > 1 && s.hi > s.lo).sort((a, b) => (b.hi - b.lo) - (a.hi - a.lo));
  for (const s of spans) {
    const xs = s.ps.map((p) => p.x).sort((a, b) => a - b);
    const want = Math.round(xs[xs.length >> 1] * 10);
    for (let d = 0; ; d++) {
      const t = want + (d % 2 ? (d + 1) >> 1 : -(d >> 1));
      if (d > slots.length * 2) throw new Error('幹線が足りない');
      if (t < 5 || t >= slots.length - 5) continue;
      if (slots[t].some(([a, b]) => a <= s.hi && b >= s.lo)) continue;
      slots[t].push([s.lo, s.hi]);
      trunkX[s.net] = t / 10 + 0.05;
      break;
    }
  }

  // ---- 横配線 (M2) のトラック割り当て (left-edge 法) ----------------------------
  interface Branch { net: Net; x0: number; x1: number; ps: Pin[]; track: number }
  const channels: Branch[][] = Array.from({ length: rows.length + 1 }, () => []);
  pins.forEach((ps, net) => {
    if (ps.length < 2) return;
    for (const ch of new Set(ps.map((p) => p.ch))) {
      const here = ps.filter((p) => p.ch === ch);
      const xs = here.map((p) => p.x);
      if (trunkX[net] !== undefined) xs.push(trunkX[net]!);
      channels[ch].push({ net, x0: Math.min(...xs), x1: Math.max(...xs), ps: here, track: 0 });
    }
  });
  const tracks = channels.map((bs) => {
    const ends: number[] = [];
    bs.sort((a, b) => a.x0 - b.x0);
    for (const br of bs) {
      let t = ends.findIndex((e) => e + 0.1 < br.x0);
      if (t < 0) t = ends.push(0) - 1;
      ends[t] = br.x1;
      br.track = t;
    }
    return ends.length;
  });

  // ---- 高さ方向の座標を確定 -------------------------------------------------
  const chZ: number[] = [], rowZ: number[] = [];
  let z = 1.5;
  rows.forEach((r, i) => {
    chZ[i] = z + 0.25;
    z += tracks[i] * PITCH + 0.5;
    if (r.bank !== undefined) z += nb * BAR_PITCH + 0.4;
    rowZ[i] = z;
    z += GATE_D;
  });
  chZ[rows.length] = z + 0.25;
  const depth = z + tracks[rows.length] * PITCH + 2;
  gates.forEach((g) => { const p = placed[g.id]; if (p.row >= 0) p.z = rowZ[p.row]; });

  // ---- 形状の生成 ----------------------------------------------------------
  const segs: Seg[] = [];
  const outs: Layout['outs'] = [];
  const ins: Layout['ins'] = gates.map(() => []);
  type P = [number, number, number];
  const seg = (net: Net, a: P, b: P, la = 0, lb = la, w = WIRE) => {
    if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) segs.push({ net, a, b, la, lb, w });
  };
  const barZ = (bank: number, bit: number) => rowZ[romR0 + bank] - 0.4 - (bit + 0.5) * BAR_PITCH;
  for (const g of gates) {
    const p = placed[g.id];
    if (p.row < 0) continue;
    outs[g.id] = [p.x + 0.5, Y.pin, p.z];
    ins[g.id] = g.inputs.map((_, k) => [p.x + PIN_X[g.inputs.length][k], Y.pin, p.z + GATE_D]);
  }
  chip.bitLines.forEach((l, bank) => l.forEach((id, bit) => {
    const bz = barZ(bank, bit), xs = gates[id].inputs.map((n) => placed[n].x + 0.5);
    placed[id] = { x: MARGIN, z: bz, w: barEnd(bit) - MARGIN, row: romR0 + bank, layer: 0 };
    outs[id] = [barEnd(bit), Y.m2, bz];
    ins[id] = xs.map((x): P => [x, Y.m2, bz]);
  }));
  // ROM のワード線: 必要なビット線とだけ接点を持つ
  for (const id of chip.wordLines) {
    const [x, y, z0] = outs[id]!;
    const zs: number[] = [];
    chip.bitLines.flat().forEach((bar) => gates[bar].inputs.forEach((n, k) => { if (n === id) zs.push(ins[bar][k][2]); }));
    if (!zs.length) continue;
    seg(id, [x, y, z0], [x, y, Math.min(...zs)]);
    for (const zz of zs) seg(id, [x, y, zz], [x, Y.m2, zz], 0, 0, WIRE * 3);
  }
  const trackZ = (ch: number, t: number) => chZ[ch] + (t + 0.5) * PITCH;
  const trunkZ = new Map<Net, number[]>();
  channels.forEach((bs, ch) => bs.forEach((br) => {
    const tz = trackZ(ch, br.track);
    seg(br.net, [br.x0, Y.m2, tz], [br.x1, Y.m2, tz]);
    for (const p of br.ps) {
      const pos = p.k < 0 ? outs[p.gate]! : ins[p.gate][p.k];
      if (barSet.has(p.gate) && p.k < 0) {
        seg(br.net, pos, [pos[0], Y.pin, pos[2]]);
        seg(br.net, [pos[0], Y.pin, pos[2]], [pos[0], Y.pin, tz]);
      } else seg(br.net, pos, [pos[0], Y.pin, tz]);
      seg(br.net, [pos[0], Y.pin, tz], [pos[0], Y.m2, tz]);
    }
    const tx = trunkX[br.net];
    if (tx !== undefined) {
      seg(br.net, [tx, Y.m2, tz], [tx, Y.m3, tz]);
      trunkZ.set(br.net, [...(trunkZ.get(br.net) ?? []), tz]);
    }
  }));
  for (const [net, zs] of trunkZ) seg(net, [trunkX[net]!, Y.m3, Math.min(...zs)], [trunkX[net]!, Y.m3, Math.max(...zs)]);

  // ---- LCD への立ち上がり線 --------------------------------------------------
  for (const n of [...chip.segs.flat(), ...chip.dps, ...Object.values(chip.marks)]) {
    const [x, y, zz] = outs[n]!;
    seg(n, [x, y, zz], [x, Y.lcd, zz], 0, 2);
  }

  // ---- キー基板 -------------------------------------------------------------
  const keyPos = keyCenters(depth);
  const rail = (i: number) => keyPos[0][0].z - 9 + i * 0.5;
  const lastRow = keyPos[4][0].z;
  chip.switches.forEach((r, ri) => r.forEach((id, ci) => {
    const { x, z: kz } = keyPos[ri][ci];
    placed[id] = { x: x - 1.5, z: kz, w: 3, row: -1, layer: 1 };
    outs[id] = [x + 1.5, Y.keyBoard, kz];
    ins[id] = [[x - 1.5, Y.keyBoard, kz], [x, Y.keyBoard + 0.3, kz]];
    placed[chip.keys[ri][ci]] = { x, z: kz, w: 1, row: -1, layer: 1 };
    seg(id, outs[id]!, [x + 1.5, Y.bar, kz], 1, 1, 0.08);
  }));
  chip.cols.forEach((n, c) => {
    const [px, py, pz] = outs[n]!;
    const cx = keyPos[0][c].x - 1.5, rz = rail(c);
    const s = (a: P, b: P, la = 1) => seg(n, a, b, la, 1, la ? 0.08 : WIRE);
    s([px, py, pz], [px, Y.colA, pz], 0);
    s([px, Y.colA, pz], [px, Y.colA, rz]);
    s([px, Y.colA, rz], [px, Y.colB, rz]);
    s([px, Y.colB, rz], [cx, Y.colB, rz]);
    s([cx, Y.colB, rz], [cx, Y.colA, rz]);
    s([cx, Y.colA, rz], [cx, Y.colA, lastRow]);
    for (let r = 0; r < 5; r++) s([cx, Y.colA, keyPos[r][c].z], [cx, Y.keyBoard, keyPos[r][c].z]);
  });
  chip.rowBars.forEach((n, r) => {
    const kz = keyPos[r][0].z, xe = 0.4 + r * 0.3, rz = rail(5 + r);
    placed[n] = { x: xe, z: kz, w: keyPos[r][4].x + 1.5 - xe, row: -1, layer: 1 };
    outs[n] = [xe, Y.bar, kz];
    ins[n] = gates[n].inputs.map((i): P => [outs[i]![0], Y.bar, kz]);
    const sink = gates.find((g) => g.inputs.includes(n))!;
    const [px, py, pz] = ins[sink.id][0];
    const s = (a: P, b: P, la = 1) => seg(n, a, b, la, 1, la ? 0.08 : WIRE);
    s([xe, Y.bar, kz], [xe, Y.colA, kz]);
    s([xe, Y.colA, kz], [xe, Y.colA, rz]);
    s([xe, Y.colA, rz], [xe, Y.colB, rz]);
    s([xe, Y.colB, rz], [px, Y.colB, rz]);
    s([px, Y.colB, rz], [px, Y.colA, rz]);
    s([px, Y.colA, rz], [px, Y.colA, pz]);
    s([px, py, pz], [px, Y.colA, pz], 0);
  });

  const blocks = [...blockRows].map(([name, b]) => ({
    name, x0: b.x0, x1: b.x1,
    z0: rowZ[b.r0] - (rows[b.r0].bank !== undefined ? nb * BAR_PITCH + 0.8 : 0.3), z1: rowZ[b.r1] + GATE_D + 0.3,
  }));
  return { width: WIDTH, depth, gates: placed, segs, blocks, outs, ins, keyPos, rows: rows.map((r, i) => ({ z: rowZ[i], gates: r.ids })) };
}
