<img src="site/icon.png" width="88" alt="">

# Let's Drawing Studio

AI の描き手と、一枚の絵を一筆ずつ描くデスクトップアプリです。描きたいものを言葉で伝えると、ラフを3案つくり、線画、塗り、仕上げまで描き進めます。気になる所は赤ペンで伝えられ、自分のペンで描き足すこともできます。

![スタジオの画面。左に道具、中央に描いている途中の絵、右に描き手とのやりとりとレイヤーが並ぶ](site/studio.png)

## ダウンロード

無料です。迷ったときは、手順もまとめた[ダウンロードページ](https://aki-0421.github.io/lets-drawing-studio/)を開いてください。

| お使いのパソコン | ダウンロード |
|---|---|
| Mac（macOS 14 以降） | [**Mac 版**](https://github.com/aki-0421/lets-drawing-studio/releases/latest/download/Lets-Drawing-Studio-Mac.dmg) |
| Windows 10 / 11（64ビット） | [**Windows 版**](https://github.com/aki-0421/lets-drawing-studio/releases/latest/download/Lets-Drawing-Studio-Windows.exe) |
| Ubuntu、Debian（64ビット） | [**.deb**](https://github.com/aki-0421/lets-drawing-studio/releases/latest/download/Lets-Drawing-Studio-Linux.deb) |
| そのほかの Linux（64ビット） | [**.AppImage**](https://github.com/aki-0421/lets-drawing-studio/releases/latest/download/Lets-Drawing-Studio-Linux.AppImage) |

## はじめかた

### 1. ダウンロードして開く

最初の一回だけ、開いてよいかをパソコンがたずねます。Apple や Microsoft の審査を通していないアプリに表示されるものです。

**Mac**

1. ダウンロードしたファイルを開き、左のアイコンを右の「アプリケーション」へドラッグします。
2. 「アプリケーション」から Lets Drawing Studio を開きます。「開いていません」と出たら「完了」を押します。
3. アップルメニューから「システム設定」、「プライバシーとセキュリティ」の順に開き、下のほうにある「このまま開く」を押します。もう一度たずねられたら、同じように「このまま開く」を押して、Mac のパスワードを入れます。

**Windows**

1. ダウンロードしたファイルを開きます。
2. 「WindowsによってPCが保護されました」と出たら、「詳細情報」、「実行」の順に押します。
3. 画面の案内にそって進めると、インストールが終わります。

**Linux**

- Ubuntu や Debian では、.deb を「アプリのインストール」で開きます。
- そのほかでは、.AppImage のプロパティで「プログラムとして実行可能」をオンにしてから開きます。

### 2. まず、見本と手描きで試す

アカウントも AI も要りません。「見本を開く」を押すと、一枚の絵が一筆ずつできていく様子を見られます。ペンを選べば、そのまま描き足せます。

### 3. AI に描いてもらう

Claude（Pro など）か ChatGPT（Plus など）の有料プランを使います。どちらか片方でも始められます。

1. 「新しい絵を描く」を開きます。足りないものがあれば、画面に出る「インストール」や「ログイン」を押して準備します。
2. 描きたいものを書いて「ラフを3案つくる」を押します。
3. 気に入った案を選ぶと、清書が始まります。完成まで30分以上かかります。

## できること

- **描いている手もとが見える。** 描き手が線を引くたびに、キャンバスに現れます。
- **赤ペンで直しを伝える。** 直したい所を丸で囲んで、ひとこと添えます。描いている途中でも伝えられます。
- **自分でも描く。** 筆圧に対応したペン、消しゴム、塗りつぶし、レイヤーの合成モードがあります。描いた線は、AI が描き直しても残ります。
- **前の状態に戻す。** 直す前や完成したときの絵が残り、見比べたり戻したりできます。
- **書き出す。** PNG、レイヤー付きの PSD、できるまでを見せるタイムラプス動画に対応しています。
- **新しいバージョンにする。** アプリが自動でダウンロードします。右上に出る「新しいバージョン」を押すと、作品を保存してから新しくなります。
- **描き手を選ぶ。** 絵を描く AI と、ラフをつくる画像生成を、[自由に組み合わせたり足したり](docs/guide/models.md)できます。

絵は「ピクチャ」の「Lets Drawing」フォルダに自動で保存されます。AI に描いてもらうときだけ、指示、渡した資料、途中の絵が、選んだ AI のサービスに送られます。

うまく動かないときは[困ったとき](https://aki-0421.github.io/lets-drawing-studio/help.html)を見てください。直らないときは [Issues](https://github.com/aki-0421/lets-drawing-studio/issues) で知らせてください。

## 開発に参加する

- [開発環境とテスト](docs/development/setup.md)
- [しくみ](docs/development/architecture.md)
- [ビルドと公開](docs/development/release.md)

## ライセンス

[Mozilla Public License 2.0](LICENSE) です。

> This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

絵を描く手順をまとめたスキル [`skills/lets-drawing`](skills/lets-drawing) だけは、[元のリポジトリ](https://github.com/aki-0421/lets-drawing)と同じ [MIT License](skills/lets-drawing/LICENSE) です。アプリに含まれるほかのソフトウェアのライセンスは [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) にあります。
