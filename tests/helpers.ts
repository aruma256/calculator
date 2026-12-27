import { buildChip } from '../src/sim/chip.ts';
import { HALF_PERIOD, Machine } from '../src/sim/machine.ts';

export const chip = buildChip();
let seed = 1;
export const setSeed = (s: number) => { seed = s; };
export const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

export const settle = (m: Machine) => {
  let n = 0;
  do {
    m.advance(HALF_PERIOD * 2 * 50);
    if (++n > 20000) throw new Error(`終わらない PC=${m.pc}`);
  } while (m.busy);
};
export const boot = () => { const m = new Machine(chip, rnd); settle(m); return m; };
export const run = (m: Machine, keys: string) => {
  for (const k of keys.split(' ').flatMap((t) => (/^[\d.]+$/.test(t) ? [...t] : [t]))) m.press(k);
  settle(m);
  return m.readDisplay();
};

