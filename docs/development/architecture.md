---
title: しくみ
description: フォルダの役割、作品の記録、描き手への依頼、画面の復帰、描画エンジン、スキルの置き場所を説明する。
updated: 2026-12-30
read_when:
  - 変更する場所を探すとき。
  - 筆順の記録、描き手とのやりとり、手描きの合成に関わる変更をするとき。
  - スキルを足す、または配布するファイルを変えるとき。
---

# しくみ

```
src/engine/      Skia（CanvasKit）で筆順の記録を描く。スキルの render.py などを移植
src/studio/      制作の段階、描き手とのやりとり、手描きの編集
src/components/  画面（shadcn/ui、Base UI）
src-tauri/src/   描き手の起動と停止、画像生成、作品フォルダ、描画エンジンの準備
engine/          描き手が使う `drawing` コマンド。スキルを呼び、結果を画面へ送る
skills/          配布するスキル。lets-drawing はアプリにも同梱
dev-skills/      このリポジトリの開発だけに使うスキル（配布しない）
site/            ダウンロードページ（GitHub Pages）
```

## 作品と記録

- **作品フォルダ**がすべての記録を持ちます。描き手が作るファイルはスキルの構成のまま、アプリの状態は `.studio/` に入ります。
- **筆順の記録**はスキルの履歴 JSON と同じ形式です。手描きには `hand_id` が付き、描き手の新しい記録と合わせるときに失われません（`src/engine/compose.ts` と `engine/hand.py` が同じ規則）。

## 描き手とのやりとり

- **依頼**は段階ごとの指示文です（`src/lib/prompts.ts`）。段階が終わったかどうかは、できたファイルを見て判断します。足りなければ続きを頼みます。
- **描き手を制限しません。** Claude Code は `bypassPermissions`、Codex は `--dangerously-bypass-approvals-and-sandbox` で起動し、確認なしでパソコン全体を使えるようにします（`src-tauri/src/agent.rs`、`src-tauri/src/images.rs`）。0.1.0 では作品フォルダの外への書き込みを防いでいましたが、Windows では Claude Code の PowerShell と Codex のコマンドがすべて拒否され、絵を描けませんでした。
- **届いていない依頼は残ります。** 描き手が受け取るまで、依頼と途中の希望を作品に保存します（`project.json` の `task` と `queue`）。止まっても、アプリを閉じても、同じ所から頼み直せます。
- **画面が落ちても戻ります。** 画面を描くプロセスが異常終了すると、読み込み直して開いていた作品へ戻ります。描き手が動いていれば、続きを頼みます（`src-tauri/src/rescue.rs`）。

## 描画エンジン

画面はスキルの描画を TypeScript に移植したもので描きます。書き出しと描き手の確認には、スキルの Python をそのまま使います。`engine/fastpath.py` が、結果を変えずに再生を速くします。

Python と部品は、最初に使うときにアプリが uv で用意します（`src-tauri/src/engine.rs`）。スキルの `requirements.txt` ごとに別の環境を作るので、スキルを更新しても前の環境と混ざりません。

## Claude Code と Codex の用意

アプリに同梱せず、公式のインストーラーをその場で取得して実行します（`src-tauri/src/install.rs`）。ログインは公式のコマンドをターミナルで開くだけで、アプリは認証情報を扱いません。

## スキルの置き場所

`.agents/skills/` と `.claude/skills/` には、両方のスキルへのリンクだけを置きます。スキルを足したら、リンクも両方に足してください。

```sh
ln -s ../../skills/<名前> .agents/skills/ && ln -s ../../skills/<名前> .claude/skills/   # 開発用なら dev-skills/<名前>
```
