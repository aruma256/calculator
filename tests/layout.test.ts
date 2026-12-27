import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChip } from '../src/sim/chip.ts';
import { layout } from '../src/sim/layout.ts';

const chip = buildChip();
const t0 = performance.now();
const L = layout(chip);
console.log(`配置配線 ${(performance.now() - t0).toFixed(0)}ms / 基板 ${L.width} × ${L.depth.toFixed(1)} / 線分 ${L.segs.length} 本 / ${L.rows.length} 行`);

test('ゲートが重なっていない', () => {
  for (const r of L.rows) for (let i = 1; i < r.gates.length; i++) {
    assert.ok(L.gates[r.gates[i]].x - L.gates[r.gates[i - 1]].x >= 0.999);
  }
  for (const g of L.gates) assert.ok(g.x >= 0 && g.x + g.w <= L.width);
});

// ここから先は seg.net を「正解」として使わず、形状だけで導通を調べる
type Box = { lo: number[]; hi: number[] };
const boxes: Box[] = L.segs.map((s) => ({
  lo: [0, 1, 2].map((k) => Math.min(s.a[k], s.b[k]) - s.w / 2),
  hi: [0, 1, 2].map((k) => Math.max(s.a[k], s.b[k]) + s.w / 2),
}));
const grid = new Map<number, number[]>();
const cells = (b: Box, f: (key: number) => void) => {
  for (let x = Math.floor(b.lo[0]); x <= Math.floor(b.hi[0]); x++)
    for (let z = Math.floor(b.lo[2]); z <= Math.floor(b.hi[2]); z++) f((x + 50) * 1000 + z + 50);
};
boxes.forEach((b, i) => cells(b, (k) => { const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); }));
const touch = (a: Box, b: Box) => [0, 1, 2].every((k) => a.lo[k] <= b.hi[k] && b.lo[k] <= a.hi[k]);
const parent = L.segs.map((_, i) => i);
const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
for (const list of grid.values()) for (let i = 0; i < list.length; i++) for (let j = 0; j < i; j++) {
  const a = list[i], b = list[j];
  if (find(a) !== find(b) && touch(boxes[a], boxes[b])) parent[find(a)] = find(b);
}
const at = (p: number[]) => {
  const e = 1e-6, b = { lo: p.map((v) => v - e), hi: p.map((v) => v + e) };
  const found = new Set<number>();
  cells(b, (k) => (grid.get(k) ?? []).forEach((i) => { if (touch(boxes[i], b)) found.add(find(i)); }));
  return found;
};

test('ショートなし: 1 つながりの導体に 2 つのネットが混ざらない', () => {
  const owner = new Map<number, number>();
  L.segs.forEach((s, i) => {
    const r = find(i);
    if (owner.has(r)) assert.equal(chip.gates[owner.get(r)!].name, chip.gates[s.net].name);
    owner.set(r, s.net);
  });
});

test('断線なし: 3D 形状から復元した接続が回路図と一致する', () => {
  const driver = new Map<number, number>();
  const keyInputs = new Set(chip.keys.flat());
  const used = new Set(chip.gates.flatMap((g) => g.inputs));
  for (const g of chip.gates) {
    if (keyInputs.has(g.id) || !used.has(g.id)) continue; // キーは指で押される機械的な入力
    const c = at(L.outs[g.id]!);
    assert.equal(c.size, 1, `${g.name} の出力`);
    driver.set([...c][0], g.id);
  }
  let n = 0;
  for (const g of chip.gates) g.inputs.forEach((want, k) => {
    if (keyInputs.has(want)) return;
    const c = at(L.ins[g.id][k]);
    assert.equal(c.size, 1, `${g.name} の入力 ${k}`);
    assert.equal(driver.get([...c][0]), want, `${g.name} の入力 ${k}`);
    n++;
  });
  console.log(`照合した接続: ${n} か所`);
});
