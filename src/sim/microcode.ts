/**
 * マスク ROM の中身。電卓としての「ふるまい」はすべてここに書かれていて、
 * ゲートで組んだ命令デコーダと BCD 加算器が 1 語ずつ実行する。
 *
 * レジスタ (13 桁 × 4 bit): X=表示, Y=もう一方の数, W/T=作業用, M=メモリー
 * 桁の範囲: M=仮数 0-9, E=小数点位置 10-11, S=符号 12, A=全部,
 *           L=最下位 0, H=表示の最上位 7, G=あふれ桁 8-9, Z=小数点位置の十の位 11
 * C は条件フラグ。TZ は「0 なら C=1」。
 */
export const FIELDS = 'MESALHGZ';
export const REGS = 'XYWTM';
export const FLAGS = ['NEW', 'DOT', 'PND', 'OPJ', 'OP0', 'OP1', 'ERR', 'MEM'] as const;
export const OPS = ['ADD', 'SUB', 'CMP', 'MOV', 'SHL', 'SHR', 'FLG', 'KEY', 'JMP', 'JC', 'JNC', 'CALL', 'RET'] as const;
export const DIGITS = 13;
export const WORD_BITS = 15;
export const ADDR_BITS = 9;

/** キー配列 [行][列] */
export const KEYS = [
  ['√', 'MC', 'MR', 'M-', 'M+'],
  ['%', '7', '8', '9', '÷'],
  ['±', '4', '5', '6', '×'],
  ['C', '1', '2', '3', '-'],
  ['AC', '0', '.', '=', '+'],
];

const digitScan = Array.from({ length: 10 }, (_, d) =>
  `${d ? 'ADD T.L,#1 ; 次の数字キーの番号へ' : 'MOV T.L,#0 ; 数字キーを 0 から順に調べる'}
  TK ${d} ; キー「${d}」は押されている?
  JC digit`).join('\n');
const keyScan = ([
  ['.', 'dot'], ['=', 'equal'], ['+', 'kadd'], ['-', 'ksub'], ['×', 'kmul'], ['÷', 'kdiv'],
  ['%', 'percent'], ['√', 'sqrt'], ['±', 'negate'], ['MR', 'mr'], ['MC', 'mc'], ['M+', 'mplus'], ['M-', 'mminus'],
] as const).map(([k, l]) => `TK ${k} ; キー「${k}」は押されている?\n JC ${l}`).join('\n');

const SOURCE = `
reset:
  MOV M.A,#0 ; 電源投入: メモリーを消す
  CF MEM
ac:
  MOV Y.A,#0 ; すべて消す
  CF PND
  CF OP0
  CF OP1
clear:
  MOV X.A,#0 ; 表示を 0 に
  CF ERR
  CF NEW
  CF DOT
  CF OPJ
release:
  KA ; キーが離されるのを待つ
  JC release
idle:
  KA ; キー入力待ち
  JNC idle
  TK AC ; キー「AC」は押されている?
  JC ac
  TK C ; キー「C」は押されている?
  JC ckey
  TF ERR ; エラー中は C と AC 以外を無視
  JC release
  ${digitScan}
  ${keyScan}
  JMP release
ckey:
  TF ERR
  JC ac
  JMP clear

digit:
  TF NEW ; 新しい数の入力開始?
  JNC dg1
  MOV X.A,#0
  CF NEW
  CF DOT
dg1:
  CF OPJ
  TZ X.H ; 8 桁いっぱい?
  JNC release
  CMP X.E,#7
  JNC release
  SHL X ; 表示を 1 桁左へ
  ADD X.L,T.L ; 空いた桁に数字を入れる
  TF DOT
  JNC release
  ADD X.E,#1 ; 小数点以下の桁数を数える
  JMP release
dot:
  TF NEW
  JNC dt1
  MOV X.A,#0
  CF NEW
dt1:
  SF DOT ; 小数点が押された
  CF OPJ
  JMP release

negate:
  TZ X.M
  JC release
  MOV T.S,#1 ; 符号を 1-符号 にする
  SUB T.S,X.S
  MOV X.S,T.S
  CF OPJ
  JMP release

mr:
  MOV X.A,M.A ; メモリーを表示へ
  JMP fresh
mc:
  MOV M.A,#0 ; メモリーを消す
  CF MEM
  JMP release
mplus:
  CALL preop
  MOV X.A,W.A
  MOV T.A,X.A
  JMP memadd
mminus:
  CALL preop
  MOV X.A,W.A
  MOV T.A,X.A
  MOV T.S,#1
  SUB T.S,X.S
memadd:
  CF PND
  TF ERR
  JC fresh
  MOV W.A,M.A
  CALL addwt
  TF ERR
  JC fresh
  MOV M.A,W.A ; メモリーを更新
  CF MEM
  TZ M.M
  JC fresh
  SF MEM
fresh:
  SF NEW ; 次の数字キーから新しい数
  CF OPJ
  JMP release

kadd:
  CALL preop
  CF OP1 ; 演算 = 足し算
  CF OP0
  JMP opset
ksub:
  CALL preop
  CF OP1 ; 演算 = 引き算
  SF OP0
  JMP opset
kmul:
  CALL preop
  SF OP1 ; 演算 = 掛け算
  CF OP0
  JMP opset
kdiv:
  CALL preop
  SF OP1 ; 演算 = 割り算
  SF OP0
opset:
  MOV X.A,W.A
  MOV Y.A,X.A ; 左辺を Y にしまう
  SF PND
  SF OPJ
  SF NEW
  JMP release

percent:
  TF PND
  JC pc1
  MOV W.A,X.A
  ADD W.E,#2 ; 100 で割る = 小数点を 2 桁動かす
  CALL norm
  MOV X.A,W.A
  JMP fresh
pc1:
  ADD X.E,#2 ; 100 で割る = 小数点を 2 桁動かす
  TF OP1
  JC equal
  CALL mul ; 足し引きの % は左辺に対する割合
  MOV X.A,W.A
  TF ERR
  JC eq2
equal:
  CALL exec
eq1:
  MOV X.A,W.A ; 答えを表示へ
eq2:
  CF PND
  JMP fresh

sqrt:
  CALL root
  MOV X.A,W.A
  JMP fresh

preop:
  TF PND ; 計算待ちの演算がある?
  JNC keep
  TF OPJ
  JNC exec
keep:
  MOV W.A,X.A
  RET

exec:
  TF PND
  JNC ex1
  TF OP1
  JNC swap
  TF OP0
  JNC ex1
swap:
  MOV T.A,X.A ; X と Y を入れ替える
  MOV X.A,Y.A
  MOV Y.A,T.A
ex1:
  TF OP1
  JC muldiv
  MOV W.A,X.A
  MOV T.A,Y.A
  TF OP0
  JNC addwt
  MOV T.S,#1 ; 引き算 = 符号を反転して足す
  SUB T.S,Y.S

addwt:
  CMP W.E,T.E ; 小数点の位置をそろえる
  JC al1
  CMP T.E,W.E
  JNC al4
  TZ T.H
  JNC al2
  SHL T
  ADD T.E,#1
  JMP addwt
al1:
  TZ W.H
  JNC al3
  SHL W
  ADD W.E,#1
  JMP addwt
al2:
  SHR W
  SUB W.E,#1
  JMP addwt
al3:
  SHR T
  SUB T.E,#1
  JMP addwt
al4:
  CMP W.S,T.S ; 符号は同じ?
  JC al5
  CMP T.S,W.S
  JC al5
  ADD W.M,T.M ; 仮数を足す
  JMP norm
al5:
  CMP W.M,T.M ; どちらが大きい?
  JC al6
  SUB W.M,T.M ; 仮数を引く
  JMP norm
al6:
  SUB T.M,W.M
  MOV W.A,T.A

norm:
  TZ W.G ; 8 桁からあふれていれば右へ詰める
  JC nm2
  SHR W
  SUB W.E,#1
  JMP norm
nm2:
  CMP W.Z,#5 ; 小数点位置が負?
  JC nm3
  TZ W.H
  JNC over
  SHL W
  ADD W.E,#1
  JMP nm2
over:
  ADD W.E,#8 ; 桁あふれ
  SF ERR
  RET
nm3:
  CMP W.E,#8 ; 小数が 7 桁を超えていれば切り捨て
  JC nm4
  SHR W
  SUB W.E,#1
  JMP nm3
nm4:
  TZ W.E ; 末尾の 0 を消す
  JC nm5
  TZ W.L
  JNC nm5
  SHR W
  SUB W.E,#1
  JMP nm4
nm5:
  TZ W.M
  JNC nm6
  MOV W.S,#0 ; -0 は 0 に
nm6:
  RET

muldiv:
  TF OP0
  JC div
mul:
  MOV W.A,#0
  MOV W.E,X.E ; 小数点位置どうしを足す
  ADD W.E,Y.E
  MOV W.S,X.S
  ADD W.S,Y.S
  CMP W.S,#2
  JC ml0
  MOV W.S,#0 ; マイナス × マイナス = プラス
ml0:
  MOV T.M,X.M ; T = かける数
  MOV T.S,#9
  ADD T.S,#1 ; 10 桁ぶん繰り返す (0 = 10)
ml1:
  TZ T.L
  JC ml2
  SUB T.L,#1
  ADD W.M,Y.M ; かけられる数を足し込む
  JMP ml1
ml2:
  SHR W ; W:T を 1 桁右へ
  SHR T link
  SUB T.S,#1
  TZ T.S
  JNC ml1
ml3:
  TZ W.M ; 上位が空になるまで右へ
  JC ml4
  SHR W
  SHR T link
  SUB W.E,#1
  JMP ml3
ml4:
  MOV W.M,T.M
  JMP norm

div:
  MOV W.A,#0
  TZ Y.M ; 0 で割った?
  JC error
  MOV W.S,X.S
  ADD W.S,Y.S
  CMP W.S,#2
  JC dv0
  MOV W.S,#0
dv0:
  TZ Y.H ; 割る数を左に詰める
  JNC dv1
  SHL Y
  ADD Y.E,#1
  JMP dv0
dv1:
  MOV W.E,X.E
  SUB W.E,Y.E
  MOV T.M,X.M ; T = 余り
dv2:
  CMP T.M,Y.M ; まだ引ける?
  JC dv3
  SUB T.M,Y.M ; 引いて
  ADD W.L,#1 ; 商を 1 増やす
  JMP dv2
dv3:
  TZ W.H
  JNC norm
  CMP W.Z,#5
  JNC dv4
  CMP W.E,#7
  JNC norm
dv4:
  SHL T ; 次の桁へ
  SHL W
  ADD W.E,#1
  JMP dv2

root:
  MOV W.A,#0
  TZ X.M
  JC nm6
  TZ X.S
  JC rt0
  SF ERR ; 負の数の平方根はエラー
rt0:
  MOV T.A,#0
  MOV T.L,#1
rt1:
  TZ X.G ; 左に詰める
  JNC rt2
  SHL X
  ADD X.E,#1
  JMP rt1
rt2:
  CMP X.E,#2 ; 小数点位置を半分に
  JC rt3
  SUB X.E,#2
  ADD T.E,#1
  JMP rt2
rt3:
  TZ X.E
  JC rt4
  SHL X
  ADD T.E,#1
rt4:
  MOV W.S,#8 ; 8 桁ぶん繰り返す
rt5:
  SHL X ; 2 桁おろす
  SHL W link
  SHL X
  SHL W link
  SUB T.L,#1
  SHL T
  ADD T.L,#1
rt6:
  CMP W.M,T.M ; 奇数 1,3,5… を順に引く
  JC rt7
  SUB W.M,T.M
  ADD T.M,#2
  JMP rt6
rt7:
  SUB W.S,#1
  TZ W.S
  JNC rt5
  SUB T.L,#1
  MOV W.M,T.M ; 5 倍して 1 桁右 = 半分
  ADD W.M,W.M
  ADD W.M,W.M
  ADD W.M,T.M
  SHR W
  MOV W.E,T.E
  ADD W.E,#3
  JMP norm
error:
  SF ERR
  RET
`;

export interface Word { addr: number; bits: number; text: string; comment: string; label: string }

export function assemble(): { words: Word[]; labels: Map<string, number> } {
  const labels = new Map<string, number>();
  const lines: { text: string; comment: string; label: string }[] = [];
  let label = '';
  for (const raw of SOURCE.split('\n')) {
    const [code, comment = ''] = raw.split(';').map((s) => s.trim());
    if (!code) continue;
    if (code.endsWith(':')) { label = code.slice(0, -1); labels.set(label, lines.length); continue; }
    lines.push({ text: code, comment, label });
  }
  if (lines.length > 1 << ADDR_BITS) throw new Error('ROM に入りきらない');

  const idx = (s: string | readonly string[], x: string) => {
    const i = s.indexOf(x);
    if (i < 0 || x === '') throw new Error(`不明な記号: ${x}`);
    return i;
  };
  const enc = (op: string, f = 0, ra = 0, i = 0, rb = 0) => (idx(OPS, op) << 11) | (f << 8) | (ra << 5) | (i << 4) | rb;
  const words = lines.map(({ text, comment, label }, addr): Word => {
    const [op, ...rest] = text.split(/[\s,]+/);
    let bits: number;
    if (op === 'ADD' || op === 'SUB' || op === 'CMP' || op === 'MOV' || op === 'TZ') {
      const [r, f] = rest[0].split('.');
      const src = op === 'TZ' ? '#1' : rest[1];
      const imm = src[0] === '#';
      if (!imm && src.split('.')[1] !== f) throw new Error(`桁範囲の不一致: ${text}`);
      bits = enc(op === 'TZ' ? 'CMP' : op, idx(FIELDS, f), idx(REGS, r), imm ? 1 : 0, imm ? +src.slice(1) : idx(REGS, src[0]));
    } else if (op === 'SHL' || op === 'SHR') {
      const r = idx(REGS, rest[0]);
      bits = enc(op, 0, r, rest[1] === 'link' ? 1 : 0, r);
    } else if (op === 'CF' || op === 'SF' || op === 'TF') {
      bits = enc('FLG', { CF: 0, SF: 2, TF: 4 }[op], 0, 0, idx(FLAGS, rest[0]));
    } else if (op === 'KA') {
      bits = enc('KEY', 4);
    } else if (op === 'TK') {
      const row = KEYS.findIndex((r) => r.includes(rest[0]));
      bits = enc('KEY', 0, idx(KEYS[row], rest[0]), 0, row);
    } else if (op === 'RET') {
      bits = enc('RET');
    } else {
      const to = labels.get(rest[0]);
      if (to === undefined) throw new Error(`不明なラベル: ${text}`);
      bits = enc(op) | to;
    }
    return { addr, bits, text, comment, label };
  });
  return { words, labels };
}
