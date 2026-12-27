import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, rnd, run, setSeed } from './helpers.ts';

/** BigInt で求めた正解と、ゲート回路の LCD 表示を比べる */
export const randomTest = (op: string, seed: number) => test(`ランダムな ${op} 150 問が正しい答えと一致する`, () => {
  setSeed(seed);
  const m = boot();
  const dec = (mant: bigint, p: number) => ({ mant, p });
  const fmt = ({ mant, p }: { mant: bigint; p: number }) => {
    // 8 桁に切り捨て → 末尾の 0 を消す
    const neg = mant < 0n; if (neg) mant = -mant;
    while (mant >= 100000000n || p > 7) { mant /= 10n; p--; }
    let err = false;
    if (p < 0) { p += 8; err = true; }
    if (!err) while (p > 0 && mant % 10n === 0n) { mant /= 10n; p--; }
    const s = mant.toString().padStart(p + 1, '0');
    return (err ? 'E' : '') + (neg && mant ? '-' : '') + s.slice(0, s.length - p) + '.' + s.slice(s.length - p);
  };
  const num = () => {
    const len = 1 + Math.floor(rnd() * 8);
    const mant = BigInt(Math.floor(rnd() * 10 ** len));
    const p = Math.floor(rnd() * Math.min(8, len + 1));
    const s = mant.toString().padStart(p + 1, '0');
    const digits = p ? `${s.slice(0, s.length - p)}.${s.slice(s.length - p)}` : s;
    if (digits.replace('.', '').length > 8) return num();
    const neg = rnd() < 0.3 && mant > 0n;
    return { ...dec(neg ? -mant : mant, p), keys: digits + (neg ? ' ±' : '') };
  };
  for (let i = 0; i < 150; i++) {
    const a = num(), c = num();
    const got = run(m, `AC ${a.keys} ${op} ${c.keys} =`);
    let want: string;
    if (op === '×') want = fmt(dec(a.mant * c.mant, a.p + c.p));
    else if (op === '÷') {
      if (c.mant === 0n) want = 'E0.';
      else want = fmt(dec((a.mant * 10n ** 30n) / c.mant, a.p - c.p + 30));
    } else {
      const p = Math.max(a.p, c.p);
      const x = a.mant * 10n ** BigInt(p - a.p), y = c.mant * 10n ** BigInt(p - c.p);
      want = fmt(dec(op === '+' ? x + y : x - y, p));
      if (got !== want) { // 桁合わせの切り捨てによる、8 桁目の 1 のずれだけは許す(実機と同じ)
        const v = (t: string) => Number(t.replace('E', ''));
        const ulp = 10 ** (Math.floor(Math.log10(Math.max(Math.abs(v(want)), 1))) - 7);
        assert.ok(Math.abs(v(got) - v(want)) <= ulp * 1.001, `${a.keys} ${op} ${c.keys}: ${got} / ${want}`);
        continue;
      }
    }
    assert.equal(got, want, `${a.keys} ${op} ${c.keys}`);
  }
});
