# 中身が動いている電卓

見た目はふつうの 8 桁電卓。ふたを開けると約 3,800 個の論理ゲートが並んでいて、その**シミュレーションの結果として**計算できます。JavaScript 側に四則演算のコードはありません。

## しくみ

| 層 | ファイル | 内容 |
| --- | --- | --- |
| ゲート | `src/sim/simulator.ts` | イベント駆動の論理シミュレータ。全ゲート遅延 1。電卓のことは何も知らない |
| 回路 | `src/sim/chip.ts` | レジスタ 5 本、1 桁 BCD 加算器、命令デコーダ、マスク ROM、表示・キー回路。フリップフロップは NAND 6 個(7474 型) |
| 手順 | `src/sim/microcode.ts` | ROM に焼き込む 379 語のマイクロコード。筆算と同じやり方で × ÷ √ % を行う |
| 配置配線 | `src/sim/layout.ts` | ゲートの配置と 3 層配線を自動生成。画面の線はすべて実際の接続 |
| 外側 | `src/sim/machine.ts` | クロック・電源投入リセット・キーを押す指 |
| 表示 | `src/scene/`, `src/app.ts` | Three.js による 3D と操作パネル |

電源投入時、各フリップフロップは毎回でたらめな値から始まり、ROM の初期化手順で 0 になります。

実物と違うところ: この回路は特定の製品の複製ではなく、当時の電卓チップの構成を参考にした独自設計です。ゲートは見えるように大きく描き、遅延は一律にしています。XOR は 1 個のゲートとして扱います。計算の端数は切り捨てです(1 ÷ 3 × 3 = 0.9999999)。

## 開発

Node.js 22.23.4 以上。

```sh
npm ci
npm run dev
npm test        # 計算の検証 + 配線の検証
npm run check   # 型検査
npm run build   # dist/ に静的ファイルを出力
```

`tests/layout.test.ts` は 3D の導体形状だけから接続を復元し、回路図と一致すること(ショート・断線なし)を確認します。

## ロリポップ！デプロイナウへのデプロイ

アダプタなしの Astro なので静的サイトとして公開されます。ビルド設定は `astro` の既定値のままで動きます(`npm ci --ignore-scripts` / `npm run build` / `dist`)。

```sh
npm install -g lolipop
lolipop login
lolipop deploy --name <name> --framework astro
```

ビルド環境の Node.js が古くて失敗する場合は、手元でビルドしたものを静的サイトとして出せます(`dist` は `.gitignore` 対象でアップロードされないため、リポジトリの外に出力します)。

```sh
npx astro build --outDir ../calculator-dist
lolipop deploy --dir ../calculator-dist --name <name> --framework static
```
