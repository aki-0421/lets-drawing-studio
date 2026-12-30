---
title: 開発環境とテスト
description: 開発に必要なソフト、起動のしかた、テストの種類と実行方法、画面の見本を切り替える方法を説明する。
updated: 2026-12-30
read_when:
  - リポジトリを手元で動かすとき。
  - テストを実行、追加、調査するとき。
  - 実際のウインドウをプログラムから操作して確かめるとき。
---

# 開発環境とテスト

必要なもの: Node.js 22 以上、pnpm、Rust（1.101 以上）、[uv](https://docs.astral.sh/uv/)、[Tauri の前提ソフト](https://tauri.app/start/prerequisites/)

```sh
pnpm install
pnpm tauri dev      # アプリを起動
pnpm dev            # 画面だけをブラウザで動かす（AI なしの見本で動く）
```

## テスト

```sh
pnpm typecheck
pnpm test           # 描画エンジン、描き手とのやりとり、補助関数
pnpm test:engine    # 描き手が使うコマンド（uv を使用）
pnpm test:ui        # 画面の操作（Chrome を使用）
pnpm build && cargo test --manifest-path src-tauri/Cargo.toml   # Rust（画面のビルドが先に必要）
```

- `WALKS=1000 pnpm test` は、描き手とのやりとり（送る、止める、閉じる、別の描き手に替えるなど）を乱数の順番で長く試します（`tests/studio/flow.test.ts`）。
- `cargo test ... -- --ignored` は、Claude Code と Codex を**本当にインストールします**。GitHub Actions だけで実行します。
- スキルのブラシを変えたら、`pnpm engine:assets` で画面側の一覧と紙目を、`pnpm engine:fixtures` で比較用の見本を作り直します。

PR と `develop` への push では、GitHub Actions（`.github/workflows/ci.yml`）が同じテストをします。Rust と描き手のコマンドのテストは、Mac、Windows、Linux の3つで動きます。

`tests/desktop/first-day.mjs` は、見本を開いて線を描き、PNG と PSD を書き出し、Claude Code にラフを出してもらうまでを、実際のアプリで確かめます。Claude のサービスは代役（`tests/desktop/stand-in.mjs`）が務めるので、アカウントは要りません。使い方はファイルの先頭にあります。

`tests/desktop/update.mjs` は、古い番号のアプリが新しい番号のアプリに自分を置き換え、開き直すまでを確かめます。鍵と配布元はその場で用意するので、公開したものには触れません。Mac では、ふだん使っているアプリと別のアプリとして動きます。

## 画面の見本

`pnpm dev` の URL に次を付けると、状態を切り替えられます。

| 指定 | 状態 |
|---|---|
| `?theme=light` | 明るい画面 |
| `?welcome&setup` | 初めて開いたとき |
| `?bare` | Claude も Codex も入っていない |
| `?offline` | インストールや、新しいバージョンの確認に失敗する |
| `?update`、`?update=broken` | 新しいバージョンがある、入れ替えに失敗する |
| `?login=no`、`?without=codex` | ログインしていない、片方だけがない |
| `?empty` | 作品がない |
| `?pace=8` | 見本の描き手を速く動かす |

## 実際のウインドウを操作する

`drive` 機能を付けたビルドは、フォルダに置いた JavaScript を画面の中で実行します（`src-tauri/src/drive.rs`）。配布するアプリには入りません。

```sh
pnpm tauri build --debug --no-bundle --features drive
LETS_DRAWING_DRIVE=<やりとりするフォルダ> LETS_DRAWING_DATA=<設定を置くフォルダ> src-tauri/target/debug/lets-drawing-studio
```

`in.js` を置くと、結果が `out.json` に出ます。アプリは二重に起動しないので、ふだん使っているアプリを閉じてから試してください。
