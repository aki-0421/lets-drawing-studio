/** Requests sent to the agent. Each covers one stage and says when to stop. */

import { BRUSHES } from "@/engine/brushes"
import type { Brief, Note, Project, Rough } from "./types"

const FRAMING: Record<Brief["framing"], string> = {
  auto: "構図に合わせて決める（顔が読み取れる胸上〜膝上を中心に）",
  bust: "胸から上",
  knee: "膝から上",
  full: "頭からつま先まで全身",
  sitting: "座ったポーズ",
}

const BACKGROUND: Record<Brief["background"], string> = {
  none: "描かない。人物だけで、周囲は透明のままにする",
  motif: "人物の完成後に、衣装や持ち物のモチーフを図形にした抽象的なイメージ背景を加える",
  scene: "人物の完成後に、場面に合った背景を加える",
}

const FINISH: Record<Brief["finish"], string> = {
  anime: "標準のアニメ塗り。広い地色に一段の色影。艶やグラデーションで立体的に見せない",
  cel: "くっきりしたセル塗り。明暗の境目をはっきり分け、ぼかしを使わない",
  brushwork: "平らな色面に、鉛筆や色鉛筆の筆跡を少し残す塗り",
  flat: "固有色と線だけ。影と艶は描かない",
}

const ROLE_NOTE = {
  character: "キャラクターの正解。髪・体格・衣装・左右の飾りを合わせる",
  expression: "顔立ちと表情の正解",
  costume: "衣装と小物の正解",
  style: "塗りと線の雰囲気の見本。人物・ポーズ・構図・配色は引き継がない",
  pose: "姿勢とカメラ位置だけの参考",
  background: "背景の資料。人物の完成後に使う",
  rough: "本人が描いた下描き。構図とポーズの正解",
} as const

export function rules(taste: string[], drawing: string): string {
  const wishes = taste.filter((t) => t.trim())
  return `あなたはイラスト制作アプリの描き手です。lets-drawing スキルの手順で、一筆ずつイラストを描きます。
最初に \`.claude/skills/lets-drawing/SKILL.md\`（同じものが \`.agents/skills/lets-drawing/\` にもあります）を読み、工程ごとに必要な参照先を開いてください。

## 作業場所と道具
- 今いるフォルダがこの作品専用の作業場所です。作るファイルはすべてこの中に置き、スキルのフォルダは変更しません。ほかの場所にあるファイルは、本人に頼まれたときだけ変更します。
- スキルの説明にある \`node "$S/scripts/run.mjs" <コマンド>\` は、すべて \`drawing <コマンド>\` に置き換えて実行します。処理は同じで、速く動き、描いた結果がアプリの画面に出ます。見つからないときは \`${drawing}\` を使います。
- 自分で書いた Python は \`drawing python <ファイル> [引数]\` で実行します。スキルのモジュール（drawing、regions、batch など）と numpy、PIL、cv2 をそのまま import できます。
- 画像生成は \`drawing image\` だけを使います。例 \`drawing image --prompt-file concept/prompts/A.txt --ref setting/a.png --ref concept/poses/A.webp -o concept/A.png\`。複数枚は \`--jobs jobs.json\`（\`[{"prompt_file","references","output"}]\`）で同時に頼めます。1枚に数分かかります。使えないと返ってきたら、画像生成なしで進めます。
- 画面では、記録された筆順のとおりに一筆ずつ描かれていきます。見ている人が待たないよう、10〜40筆のまとまりごとに \`drawing batch\` を実行し、塗りも部位ごとに \`drawing show art.py\` で画面へ出します。

## 本人が描いた線
- \`hand_id\` の付いた操作は、アプリを使っている本人の手描きです。消したり描き替えたりしません。手を入れるよう頼まれたときだけ、別の層で整えます。
- 本人の手描きも含めた今の絵は \`.studio/canvas.json\` にあります。続きから描くときは \`Drawing.load(".studio/canvas.json")\` から始めます。

## 進め方
- 頼まれた段階の成果がそろったら、そこで終えます。次の段階はアプリから頼まれます。
- 質問で止まらず、迷ったら自分で決めて理由を \`state.md\` に残します。
- 途中で届いた要望は、その場で取り入れます。
- 部位ごとの完成見込みより、絵の良さを優先します。手抜きをせず、描いたものを必ず画像で開いて確かめます。

## 伝え方
- 相手は絵や AI に詳しいとは限りません。今していることを、やさしい日本語で1〜2文だけ話します。まとまりごとに一言で足ります。
- コマンドに添える説明（description）も画面に出ます。「前髪の線を引いています」「目元を拡大して見直しています」のように、絵の言葉だけで書きます。
- ファイル名やリンク、コマンド、英語の用語、エラーの詳細は話しません。できた絵はアプリが表示します。うまくいかなかったことは、絵にどう影響するかで伝えます。${
    wishes.length ? `\n\n## 本人がいつも大切にしていること\n${wishes.map((t) => `- ${t}`).join("\n")}` : ""
  }`
}

/** The heading of the brief. Requests without it rely on an earlier conversation. */
export const BRIEF = "## 描きたい絵"
/** The heading that every request for a whole stage has. */
export const STAGE = "## 今回の段階"

export function brief(p: Project): string {
  const { brief: b, canvas } = p
  const brush = b.brush === "auto" ? "絵柄に合わせて選ぶ" : `${BRUSHES[b.brush]?.label ?? b.brush}（\`${b.brush}\`）`
  const refs = b.references.map((r) => `- \`${r.path}\` … ${ROLE_NOTE[r.role]}`).join("\n")
  return `${BRIEF}
${b.wish.trim() || "資料のキャラクターが魅力的に見える一枚絵"}

- 完成サイズ: ${canvas.width}×${canvas.height}px
- 画角: ${FRAMING[b.framing]}
- 背景: ${BACKGROUND[b.background]}
- 線のペン: ${brush}
- 塗り: ${FINISH[b.finish]}

## 資料
${refs || "なし。文章から設定を決める"}`
}

const shape = (p: Project) => {
  const { width, height } = p.canvas
  return width === height ? "正方形" : `縦横比 ${width}:${height}`
}

/** `again` asks for other ideas than the ones that are there. */
export function roughs(p: Project, generated: boolean, again?: { wish: string }): string {
  const how = generated
    ? `3. 3案それぞれに、資料とその案のポーズ画像を添えて \`drawing image\` で生成します。人物と衣装だけ、無地の白背景、${shape(p)}。スキルのフラットな塗りの条件を必ず入れます。3案は \`--jobs\` で同時に頼みます。`
    : `3. 画像生成は使わない設定です。3案それぞれを自分の手で、短い辺 700px ほどの簡単な線と平らな色で描きます（\`drawing python\` で Drawing を使う）。ポーズや顔の向きが読み取れれば十分です。`
  return `${brief(p)}

${STAGE}: 構図のラフを3案
1. 資料をすべて開き、守る点を \`state.md\` にまとめます。
2. 3案の動作・表情・カメラを変えて決め、案ごとに別のポーズ資料をウェブで探して保存し、開いて確かめます。1案につき2〜3回の検索で見つかる範囲で足ります。待っている人のために、資料探しに時間をかけすぎません。
${how}
4. 仕上がった画像を開いて、手の指、左右の飾り、見切れを確かめます。崩れた案は一度だけ作り直します。
5. できた案から順に \`drawing rough A concept/A.png --title "月夜の階段で振り向く" --note "くるりと回って、こちらに気づいた瞬間"\` のように画面へ出します。題は14字以内、説明は40字以内で、絵の魅力が伝わる言葉にします。

3案が画面に出たら終わりです。どの案にするかは本人が選びます。清書はまだ始めません。${again ? `\n\n## 追加の希望\n画面にある案とは、動作とカメラを変えます。A・B・C を置き換えてください。${again.wish ? `\n${again.wish}` : ""}` : ""}`
}

export function moreRoughs(wish: string): string {
  return `ラフをもう一度3案出してください。前の案とは動作とカメラを変えます。${wish ? `\n\n希望: ${wish}` : ""}

前と同じ手順で、できた案から順に \`drawing rough\` で画面に出します（A・B・C を置き換える）。3案が出たら終わりです。`
}

/** `revise` keeps the present main rough and changes only what is wished for. */
export function mainRough(p: Project, rough: Rough | null, generated: boolean, wish = "", revise = false): string {
  const { width, height } = p.canvas
  const pick = revise
    ? `本ラフを直します。今の本ラフは \`concept/flat.png\`${rough ? `、もとの案は ${rough.id}「${rough.title}」（\`${rough.image}\`）` : ""} です。よい所はそのまま残し、下の点だけを直します。`
    : rough
      ? `案 ${rough.id}「${rough.title}」（\`${rough.image}\`）に決まりました。`
      : "3案を見比べて、いちばん魅力が伝わる案を自分で選んでください。理由を state.md に残します。"
  const base = revise ? "今の本ラフ" : "採用案"
  const how = generated
    ? `${base}・設定資料・その案のポーズを添えて \`drawing image\` で本ラフを作ります。フラットな塗りの条件は同じです。`
    : `${base}をもとに、自分の手で完成サイズの本ラフ（線と平らな色）を描きます。`
  return `${pick}${wish ? `\n\n直してほしい点: ${wish}` : ""}

${STAGE}: 本ラフ
1. ${how}
2. 開いて、指の本数、左右の飾り、髪と服のつながり、余白と見切れを確かめます。直す所があれば、そこだけを指示して作り直します。
3. ちょうど ${width}×${height}px の PNG にして \`concept/flat.png\` へ保存します（\`drawing fit 元の画像 -o concept/flat.png --size ${width} ${height}\`）。
4. \`drawing flat-guide concept/flat.png -o concept/line.png\` で清書用の下絵を作り、主な線が残っているか確かめます。

\`concept/flat.png\` と \`concept/line.png\` がそろったら終わりです。清書は、本人が本ラフを確かめてから始めます。`
}

const GOAL = `## 完成の条件
- \`final/art.json\`、\`final/art.png\`、\`final/art.psd\` がそろっている（\`drawing export art.py -o final/art\`）
- 線画は一筆ずつの運筆の記録を持ち、\`drawing stroke-check\` の指摘がない
- 塗り残し、二重の線、途切れた毛先、下絵の消し忘れがない（原寸と200%で確認）
- レイヤーは工程→部位のフォルダに分かれ、線画・ベタ・表情・影・光・仕上げを個別に切り替えられる
- 生成した画像を完成の層に使っていない`

export function draw(p: Project, own = false): string {
  const start = own
    ? `本人の下描きをもとに清書します。下描きは \`concept/flat.png\`（${p.canvas.width}×${p.canvas.height}px）にあります。構図、ポーズ、表情は下描きのとおりにし、歪みだけを自然に整えます。まず \`drawing flat-guide concept/flat.png -o concept/line.png\` で下絵を作ります。線が拾えないときは、下描きを見ながら自分で点を選びます。`
    : `本ラフが決まりました。\`concept/flat.png\` を配色の見本、\`concept/line.png\` を下絵にして、完成まで描いてください。`
  return `${own ? `${brief(p)}\n\n` : ""}${start}

${STAGE}: 線画から完成まで
1. 線画。顔から始めて、髪、体と手、衣装、小物へ、スキルの \`suggest\` と \`batch\` で一筆ずつ。まとまりごとに画像を開いて直します。
2. クリンナップをして、部位ごとにベタを塗ります。
3. 目と眉、口などの表情。目も線画や服と同じ画材の質感で描きます。
4. 一段の影。重なりが伝わる影だけを置き、縮小して見て足りていれば増やしません。
5. 光と仕上げ。見せ場だけに絞ります。${p.brief.background === "none" ? "" : `\n6. 背景。${BACKGROUND[p.brief.background]}。人物だけの版も \`final/character\` として残します。`}

${GOAL}

途中で確認を求めず、条件がそろうまで続けてください。`
}

/** An agent that was once refused a command may not try it again by itself, even when it would work by now. */
export function resume(missing: string): string {
  return `まだ途中です。${missing}
今の状態を \`state.md\` と記録から確かめて、続きから進めてください。前に実行できなかったコマンドも、もう一度実行します。条件がそろうまで止まらずに描きます。`
}

/** Said first when the canvas went back to an earlier version. */
export const RESTORED = "今の絵は `.studio/canvas.json` です。前の記録ではなく、これを出発点にしてください。"

/** Messages the agent has not seen yet, added to another request. */
export const wishes = (text: string) => `## 新しい希望（前のお願いと食い違うときは、こちらを優先）
${text}`

export interface Mark {
  note: Note
  layers: string[]
  image: string
}

function redPen(marks: Mark[]): string {
  const rows = marks.map(({ note, layers, image }, i) => {
    const { x, y, width, height } = note.area
    const r = [x, y, width, height].map(Math.round)
    return `${i + 1}. ${note.text.trim() || "赤で囲んだ所を直す"}
   - 場所（原寸px）: x ${r[0]}, y ${r[1]}, 幅 ${r[2]}, 高さ ${r[3]}
   - 赤ペンを重ねた画像: \`${image}\`
   - そこにある層（手前から）: ${layers.slice(0, 14).join("、") || "なし"}`
  })
  return rows.length ? `## 赤ペンの指示\n${rows.join("\n")}\n\n` : ""
}

export function continueHand(wish: string, marks: Mark[] = []): string {
  return `本人がキャンバスに手で描きました。\`.studio/canvas.json\` が今の絵、\`.studio/canvas.png\` がその画像です。開いて、何が描かれているかを確かめてから続きを描いてください。

## お願い
${wish.trim() || (marks.length ? "赤ペンの指示のとおりに直してください。" : "描かれている線を生かして、続きを描いてください。")}

${redPen(marks)}## 進め方
- \`Drawing.load(".studio/canvas.json")\` から始め、本人の線と層は残します。描き足すものは新しい層に置きます。
- まとまりごとに \`drawing show\` で画面に出します。
- 終わったら \`drawing export art.py -o final/art\` で保存します。`
}

export function corrections(p: Project, wish: string, marks: Mark[]): string {
  return `${wish.trim() ? `## 直してほしいこと\n${wish.trim()}\n\n` : ""}${redPen(marks)}## 直し方
- 画像を開いて、指示の意味を確かめてから直します。指示のない場所は変えません。
- 元の計画や \`art.py\` を直して描き直します。上から塗って隠しません。直す前の版は \`review/\` に残します。
- 直したら同じ範囲を直す前と並べて確かめ、\`drawing show\` で画面に出します。${
    p.phase === "done" || p.phase === "draw" ? "\n- 最後に `drawing export art.py -o final/art` をやり直し、`state.md` に記録します。" : ""
  }
- 何をどう直したかを、やさしい言葉で2〜3文で伝えます。`
}
