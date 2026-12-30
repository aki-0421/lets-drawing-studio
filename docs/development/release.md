---
title: ビルドと公開
description: 新しいバージョンを公開する手順、配布ファイルの作り方と名前、自動更新の配り方と鍵、署名の状態、ダウンロードページの更新、ライセンス一覧の更新を説明する。
updated: 2026-12-30
read_when:
  - 新しいバージョンを公開するとき。
  - 配布ファイル、インストール画面、ダウンロードページを変えるとき。
  - 自動更新の配り方や鍵を変えるとき。
  - アプリに署名を付けるとき。
  - 依存パッケージを足したり更新したりするとき。
---

# ビルドと公開

## 新しいバージョンを公開する

1. `package.json` の `version` を上げ、`src-tauri/Cargo.toml` も同じ番号にします。`src-tauri` で `cargo check` を実行すると、`Cargo.lock` の番号もそろいます。アプリの表示と配布ファイルは `package.json` の番号を使います。
2. 変更を `develop` に入れ、CI が通ったことを確かめます。
3. 同じ番号のタグを push します。

```sh
git tag v0.2.0 && git push origin v0.2.0
```

`.github/workflows/release.yml` が Mac、Windows、Linux でビルドし、インストールして起動できることを確かめてから、GitHub の Releases に公開します。画面の写真は、ワークフローの Artifacts の `pictures-*` で見られます。

公開した版は、使っている人のアプリにもすぐに届き始めます（[自動更新](#自動更新)）。あとから不具合に気づいたときは、その Release を「pre-release」に変えると、まだ入れ替えていない人へは届かなくなります。すでに入れ替えた人は前の版に戻せないので、番号を上げた版を公開してください。

公開せずに試すときは、`try/` で始まる名前のブランチを push します。

Mac のジョブは、GitHub の機械が混んでいると、15分ほど待ったあとに取り消されることがあります。そのときは、ワークフローの画面で「Re-run failed jobs」を押してください。

## 配布ファイル

| ファイル | 対象 |
|---|---|
| `Lets-Drawing-Studio-Mac.dmg` | macOS 14 以降（Apple シリコンと Intel） |
| `Lets-Drawing-Studio-Windows.exe` | Windows 10 以降（64ビット） |
| `Lets-Drawing-Studio-Linux.deb`、`.AppImage` | Linux（64ビット） |
| `latest.json`、`update-mac.app.tar.gz` | アプリが自分を更新するときに使う（人はダウンロードしない） |

ダウンロードのリンクは `releases/latest/download/<ファイル名>` で、いつも最新版を指します。**ファイル名を変えると、ページ、README、すでに広まったリンクが切れます。**

Mac の .dmg を開いた画面には、最初に開くときの手順も描いてあります（`scripts/dmg.py`）。

## 自動更新

0.2.0 以降のアプリは、`releases/latest/download/latest.json` で新しいバージョンを知り、そこに書かれたファイルで自分を置き換えます。Windows と Linux は配布ファイルを、Mac は .dmg の代わりに `update-mac.app.tar.gz` を使います。アプリの中の動きは[しくみ](architecture.md#アプリの更新)にあります。

ファイルには、公開のジョブが `scripts/latest.mjs` で署名を付けます。アプリは `src-tauri/tauri.conf.json` の `pubkey` に合わないファイルを入れません。鍵は、リポジトリの Secrets にあります。

| Secret | 内容 |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | 秘密鍵 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 秘密鍵のパスワード |

**秘密鍵を失うと、すでに使っている人へ更新を届けられなくなります。** Secrets は読み出せないので、控えを別の場所に保管してください。失ったときは `pnpm tauri signer generate` で作り直し、`pubkey` も替えて公開します。それまでのアプリは鍵の違う版を受け付けず、知らせもしないので、一度だけ手で入れ直してもらうよう、別の方法で伝えてください。

更新の流れは、CI が Mac、Windows、Linux で実際のアプリを使って確かめます（`tests/desktop/update.mjs`）。

## 手元の Mac で作る

結果は `release/` に入ります。

```sh
pnpm build:mac
pnpm build:windows   # Docker の中で cargo-xwin によるクロスコンパイル
pnpm build:linux     # Docker（x86_64）
```

Windows 版と Linux 版のビルドは、中間ファイルを含めて Docker に合計 15GB ほど使います。空きが足りないと Docker ごと止まるので、先に確かめてください。終わったら `lets-drawing-` で始まるイメージとボリュームは消せます。

Windows 版のビルドでは、cargo-xwin が Microsoft の CRT と Windows SDK をダウンロードします。[利用条件](https://go.microsoft.com/fwlink/?LinkId=2086102)に同意したうえで実行してください。

## 開発元の証明書

今の配布ファイルには、開発元の証明書による署名がありません。そのため、初めて開くときに Mac と Windows が確認の画面を出します。

Mac の確認をなくすには、[Apple Developer Program](https://developer.apple.com/jp/programs/) の「Developer ID Application」証明書が要ります。リポジトリの Secrets に次を入れると、リリースのワークフローが署名と公証をします。.dmg の画面からは、最初に開くときの手順が消えます。この経路は、証明書がないためまだ試していません。

| Secret | 内容 |
|---|---|
| `APPLE_CERTIFICATE` | 証明書（.p12）を base64 にしたもの |
| `APPLE_CERTIFICATE_PASSWORD` | .p12 のパスワード |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: 名前 (チームID)` |
| `APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID` | 公証に使うアカウント、App 用パスワード、チーム ID |

署名を始めたら、ダウンロードページ、README、`site/help.html` から Mac の確認の手順を外してください。

## ダウンロードページ

`site/` を `develop` に入れると、`.github/workflows/pages.yml` が <https://aki-0421.github.io/lets-drawing-studio/> を更新します。`?os=mac`、`?os=windows`、`?os=linux` を付けると、ほかのパソコン向けの表示を確かめられます。

## ライセンスの一覧

依存パッケージを変えたら、アプリに同梱する `THIRD_PARTY_LICENSES.txt` を作り直します。

```sh
pnpm licenses:collect
```
