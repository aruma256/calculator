import { BLOCKS } from './blocks.ts';
import { Lcd } from './scene/lcd.ts';
import { World, type View } from './scene/world.ts';
import { buildChip } from './sim/chip.ts';
import { layout } from './sim/layout.ts';
import { HALF_PERIOD, Machine, REAL_HZ } from './sim/machine.ts';
import { KEYS, REGS } from './sim/microcode.ts';
import type { GateType } from './sim/netlist.ts';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const el = (tag: string, cls = '', text = '') => { const e = document.createElement(tag); e.className = cls; e.textContent = text; return e; };

const chip = buildChip();
const L = layout(chip);
const machine = new Machine(chip);
const lcd = new Lcd(chip);
let world: World;
try {
  world = new World($<HTMLCanvasElement>('#stage'), chip, L, lcd);
} catch (e) {
  $('#nogl').hidden = false;
  throw e;
}
const kb = new Lcd(chip); // 手元パネル用の LCD
$('#mini-lcd').append(kb.canvas);

// ---- キー -----------------------------------------------------------------
const keyDown = (key: string) => {
  if (machine.held.has(key) || machine.queue.length > 24) return;
  machine.held.add(key);
  machine.press(key);
  caption('');
  if (paused) setPaused(false);
};
const keyUp = (key: string) => { machine.held.delete(key); };
world.onKeyDown = keyDown;
world.onKeyUp = keyUp;
const pad = $('#mini-keys');
const padKeys = new Map<string, HTMLElement>();
KEYS.flat().forEach((k) => {
  const b = el('button', /^[\d.]$/.test(k) ? '' : /C$/.test(k) && k.length < 3 && k !== 'MC' ? 'clr' : 'fn', { '-': '−', 'M-': 'M−', '±': '+/−' }[k] ?? k) as HTMLButtonElement;
  b.type = 'button';
  b.addEventListener('pointerdown', () => keyDown(k));
  for (const t of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(t, () => keyUp(k));
  b.addEventListener('click', (e) => { if (e.detail === 0) { keyDown(k); keyUp(k); } }); // キーボード操作
  pad.append(b);
  padKeys.set(k, b);
});
machine.onKey = (k, down) => { world.finger(k, down); padKeys.get(k)!.classList.toggle('on', down); };
const KEYMAP: Record<string, string> = { '*': '×', '/': '÷', Enter: '=', Escape: 'AC', Backspace: 'C', Delete: 'C', ',': '.', x: '×' };
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (e.target instanceof Element && e.target.closest('button, input, summary') && ['Enter', ' '].includes(e.key)) return;
  const k = KEYMAP[e.key] ?? e.key;
  if (!padKeys.has(k)) return;
  e.preventDefault();
  keyDown(k);
});
addEventListener('keyup', (e) => keyUp(KEYMAP[e.key] ?? e.key));
addEventListener('blur', () => machine.held.clear());

// ---- 速度 -----------------------------------------------------------------
const MAX_RATE = REAL_HZ * HALF_PERIOD * 2; // ゲート遅延/秒
const MIN_RATE = 6;
let rate = MAX_RATE;
let paused = false;
const slider = $<HTMLInputElement>('#speed');
const isSlow = () => rate < 20000;
const setRate = (r: number) => {
  rate = Math.min(MAX_RATE, Math.max(MIN_RATE, r));
  slider.value = String((Math.log(rate / MIN_RATE) / Math.log(MAX_RATE / MIN_RATE)) * 100);
  $('#speed-label').textContent = rate >= MAX_RATE * 0.99 ? '実速'
    : `${Math.round(MAX_RATE / rate).toLocaleString()} 分の 1`;
  $<HTMLButtonElement>('#full').disabled = rate >= MAX_RATE * 0.99;
};
const setPaused = (p: boolean) => {
  paused = p;
  $('#pause').textContent = p ? '再開' : '一時停止';
};
slider.addEventListener('input', () => { setRate(MIN_RATE * (MAX_RATE / MIN_RATE) ** (+slider.value / 100)); });
$('#pause').addEventListener('click', () => setPaused(!paused));
$('#step-gate').addEventListener('click', () => { setPaused(true); if (isSlow() === false) setRate(30); machine.advance(1, Infinity, true); });
$('#step-clock').addEventListener('click', () => { setPaused(true); if (isSlow() === false) setRate(30); machine.advance(HALF_PERIOD * 2); });
$('#full').addEventListener('click', () => { setPaused(false); setRate(MAX_RATE); });

// ---- 視点 -----------------------------------------------------------------
const insets = () => {
  const narrow = innerWidth < 860;
  const inside = document.body.dataset.view !== 'calc';
  world.inset = narrow
    ? { left: 0, right: 0, top: inside ? 134 : 60, bottom: inside ? Math.round(innerHeight * 0.4) + 84 : 80 }
    : { left: inside ? 270 : 0, right: inside ? 350 : 0, top: 30, bottom: inside ? 128 : 80 };
  world.resize();
};
/** 見ている場所を URL に残す(例: #board/ALU) */
const setHash = (v: View, block = '') => {
  const h = v === 'calc' ? '' : `#${v}${block && `/${block}`}`;
  if (location.hash !== h) history.replaceState(null, '', h || location.pathname + location.search);
};
const caption = (text: string) => {
  $('#caption').hidden = !text;
  $('#caption').textContent = text;
};
const markView = (v: View) => {
  document.body.dataset.view = v;
  document.querySelectorAll<HTMLElement>('#views button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  insets();
};
const setView = (v: View) => {
  markView(v);
  world.setView(v);
  setHash(v);
  caption(v === 'board' ? 'ゲートを押すと、つながっている線をたどれます。' : '');
};
document.querySelectorAll<HTMLElement>('#views button').forEach((b) => b.addEventListener('click', () => { select(null); setView(b.dataset.v as View); }));
let lastWidth = innerWidth;
addEventListener('resize', () => {
  insets();
  // スマホのアドレスバーの出入り(高さだけの変化)では視点を戻さない
  if (innerWidth !== lastWidth) world.setView(world.view);
  lastWidth = innerWidth;
});
$('#hand-toggle').addEventListener('click', () => {
  const open = $('#hand').classList.toggle('open');
  $('#hand-toggle').setAttribute('aria-expanded', String(open));
  $('#hand-toggle').textContent = open ? 'キーを閉じる' : 'キーを開く';
});
const focusBlock = (name: string) => {
  const b = L.blocks.find((x) => x.name === name)!;
  markView('board');
  world.focus(b.x0, b.x1, b.z0, b.z1);
  setHash('board', name);
  caption(BLOCKS[name].text);
};

// ---- ブロック一覧 -----------------------------------------------------------
for (const b of L.blocks) {
  const d = el('button', '', BLOCKS[b.name].title) as HTMLButtonElement;
  d.type = 'button';
  d.addEventListener('click', () => { select(null); focusBlock(b.name); });
  $('#blocks').append(d);
}

// ---- ゲートの詳細 -----------------------------------------------------------
const RULE: Record<GateType, string> = {
  INPUT: '回路の外から来る信号です。', BUF: '入力をそのまま出力します。', NOT: '入力を反転します。',
  AND: '入力が全部 1 のときだけ 1 になります。', NAND: '入力が全部 1 のときだけ 0 になります。',
  OR: '入力のどれかが 1 なら 1 になります。', NOR: '入力が全部 0 のときだけ 1 になります。',
  XOR: '2 つの入力が違うときだけ 1 になります。', SW: 'キーが押されている間だけ、列の線と行の線をつなぎます。',
  BAR: 'つながっている線のどれかが 1 なら 1 になります。',
};
const LIST_CAP = 6;
let live: { node: HTMLElement; net: number }[] = [];
const select = (g: number | null, move = false) => {
  live = [];
  const box = $('#gate');
  box.hidden = g === null;
  $('#overview').hidden = g !== null;
  world.select(g, g === null ? [] : chip.gates[g].inputs);
  if (g === null) return;
  caption('');
  $('#side').scrollTop = 0;
  const gate = chip.gates[g];
  const link = (net: number) => {
    const b = el('button', 'net') as HTMLButtonElement;
    b.type = 'button';
    const v = el('b', 'bit');
    b.append(v, el('span', '', chip.gates[net].name));
    b.addEventListener('click', () => select(net, true));
    live.push({ node: v, net });
    return b;
  };
  const list = (title: string, cls: string, nets: number[]) => {
    const s = el('div', `nets ${cls}`);
    s.append(el('h3', '', title), ...nets.slice(0, LIST_CAP).map(link));
    if (nets.length > LIST_CAP) {
      const more = el('button', '', `${nets.length} 個すべて表示`) as HTMLButtonElement;
      more.type = 'button';
      more.addEventListener('click', () => more.replaceWith(...nets.slice(LIST_CAP).map(link)));
      s.append(more);
    }
    return s;
  };
  const out = el('b', 'bit');
  live.push({ node: out, net: g });
  const head = el('div', 'head');
  const close = el('button', '', '閉じる') as HTMLButtonElement;
  close.type = 'button';
  close.addEventListener('click', () => select(null));
  head.append(out, el('strong', '', { SW: 'キー接点', BAR: '合流線', INPUT: '入力端子' }[gate.type as string] ?? gate.type), close);
  const fan = [...machine.sim.fanout(g)];
  box.replaceChildren(head, el('p', '', gate.name), el('p', '', RULE[gate.type]));
  if (gate.inputs.length) box.append(list('入力', 'in', gate.inputs));
  if (fan.length) box.append(list('出力先', 'out', fan));
  if (move && !L.gates[g].layer && gate.type !== 'BAR') {
    const p = L.gates[g];
    markView('board');
    world.focus(p.x - 9, p.x + 10, p.z - 6, p.z + 7);
    setHash('board');
  }
};
world.onPick = (g) => select(g);

// ---- 見どころ ---------------------------------------------------------------
const wordAt = (label: string, text: string) => chip.words.find((w) => w.label === label && w.text === text)!.addr;
interface Demo { title: string; note: string; keys: string; at: number; rate: number; look: () => void }
const zoomReg = (r: string) => () => {
  const b = L.blocks.find((x) => x.name === `REG_${r}`)!;
  markView('board');
  world.focus(b.x0 - 0.5, b.x0 + 24, b.z0, b.z1);
  setHash('board', b.name);
};
const DEMOS: Demo[] = [
  { title: '7 + 5', note: '加算器が 7 と 5 を足し、答えの 2 と、次の桁への繰り上がり 1 に分けます。', keys: 'AC 7 + 5 =', at: wordAt('al4', 'ADD W.M,T.M'), rate: 14, look: () => focusBlock('ALU') },
  { title: '5 を記憶', note: 'レジスタ X の左端にある NAND の組が 5 を記憶します。', keys: 'AC 5', at: wordAt('dg1', 'ADD X.L,T.L'), rate: 10, look: zoomReg('X') },
  { title: '84 ÷ 4', note: 'レジスタ T から 4 を繰り返し引き、引けた回数をレジスタ W に数えます。', keys: 'AC 84 ÷ 4 =', at: wordAt('dv2', 'CMP T.M,Y.M'), rate: 12000, look: () => setView('board') },
];
const startDemo = (d: Demo) => {
  select(null);
  setPaused(false);
  machine.queue.length = 0;
  machine.held.clear();
  setRate(MAX_RATE);
  machine.breakAt = null;
  const keys = d.keys.split(' ').flatMap((t) => (/^\d+$/.test(t) ? [...t] : [t]));
  d.look();
  caption(d.note);
  keys.forEach((k) => machine.press(k));
  machine.breakAt = d.at;
  machine.onBreak = () => setRate(d.rate);
};
DEMOS.forEach((d) => {
  const b = el('button', '', d.title) as HTMLButtonElement;
  b.type = 'button';
  b.addEventListener('click', () => startDemo(d));
  $('#demos').append(b);
});

// ---- 観測パネル -------------------------------------------------------------
const REG_JA: Record<string, string> = { X: '表示', Y: '相手の数', W: '計算用', T: '計算用', M: 'メモリー' };
/** 1 行 = 符号 + 10 桁。小数点は桁の右に付ける */
const regCells = [...REGS].map((r) => {
  const row = el('div', 'reg');
  const sign = el('i');
  const cells = Array.from({ length: 10 }, () => el('i'));
  row.append(el('b', '', r), el('span', '', REG_JA[r]), sign, ...cells);
  $('#regs').append(row);
  return { r, sign, cells };
});
const FLAG_JA: Record<string, string> = { NEW: '次は新しい数', DOT: '小数点', PND: '演算待ち', OPJ: '演算キーの直後', OP0: '演算の種類', OP1: '演算の種類', ERR: 'エラー', MEM: 'メモリー' };
const set = (e: HTMLElement, t: string) => { if (e.textContent !== t) e.textContent = t; };
const EXPLAIN: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^TF (\w+)/, (m) => `フラグ「${FLAG_JA[m[1]]}」を調べる`], [/^SF (\w+)/, (m) => `フラグ「${FLAG_JA[m[1]]}」を立てる`],
  [/^CF (\w+)/, (m) => `フラグ「${FLAG_JA[m[1]]}」を下ろす`], [/^TZ (\w)/, (m) => `${m[1]} の桁が 0 か調べる`],
  [/^JNC/, () => '条件が不成立なら分岐'], [/^JC/, () => '条件が成立なら分岐'], [/^JMP/, () => '無条件に分岐'],
  [/^CALL/, () => '手順を呼び出す'], [/^RET/, () => '呼び出し元へ戻る'], [/^CMP/, () => '大小を比べる'],
  [/^MOV (\w)/, (m) => `${m[1]} へ書き写す`], [/^SHL (\w)/, (m) => `${m[1]} を左へ 1 桁ずらす`], [/^SHR (\w)/, (m) => `${m[1]} を右へ 1 桁ずらす`],
  [/^ADD (\w)/, (m) => `${m[1]} に足す`], [/^SUB (\w)/, (m) => `${m[1]} から引く`],
];
const updatePanel = () => {
  const w = machine.instruction;
  if (w) {
    set($('#ins'), w.text);
    let c = w.comment;
    if (!c) for (const [re, f] of EXPLAIN) { const m = w.text.match(re); if (m) { c = f(m); break; } }
    set($('#ins-note'), c);
  }
  const d = machine.chip.probe.digit.findIndex((n) => machine.sim.val[n]);
  for (const { r, sign, cells } of regCells) {
    const v = machine.regDigits(r);
    const point = v[11] === 0 ? v[10] : -1;
    set(sign, v[12] === 1 ? '−' : '');
    cells.forEach((c, k) => {
      const i = 9 - k;
      set(c, v[i] < 10 ? String(v[i]) : ''); // 電源投入直後の、数字でない値は空欄
      c.classList.toggle('point', i === point);
      c.classList.toggle('now', isSlow() && i === d);
    });
  }
  for (const { node, net } of live) { const v = machine.sim.val[net]; set(node, String(v)); node.classList.toggle('on', v === 1); }
};

// ---- メインループ ------------------------------------------------------------
setRate(MAX_RATE);
const openHash = () => {
  select(null);
  const [v, block] = location.hash.slice(1).split('/');
  if (v === 'board' && L.blocks.some((b) => b.name === block)) focusBlock(block);
  else setView((['xray', 'explode', 'board'].includes(v) ? v : 'calc') as View);
};
addEventListener('hashchange', openHash);
openHash();
let last = performance.now(), carry = 0, frames = 0;
const loop = (now: number) => {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  // スロー中でも、前の処理が残っていてキーを読めないあいだは早送りする
  const wait = !paused && isSlow() && machine.waiting;
  if (!paused) {
    carry += (wait ? MAX_RATE : rate) * dt;
    const t = Math.floor(carry);
    carry -= t;
    if (t) machine.advance(t, performance.now() + 9, isSlow() && !wait, wait);
  }
  world.frame(machine, dt, isSlow() && !wait);
  if (document.body.dataset.view !== 'calc') {
    kb.update(machine.sim.val, dt);
    if (frames++ % 3 === 0) updatePanel();
  }
  requestAnimationFrame(loop);
};
requestAnimationFrame(loop);
document.body.classList.add('ready');
if (import.meta.env.DEV || location.search.includes('debug')) Object.assign(window, { __calc: { machine, chip, L, world, select } });
