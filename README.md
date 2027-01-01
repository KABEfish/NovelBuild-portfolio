# <img src="docs/screenshots/icon.png" width="42" alt=""> NovelBuild

**締切までに、どの場面をいつ書くか。**

小説の章立てを変えるたびに、予定表や進捗表を書き直していませんか。NovelBuildは、締切に向けて小説を書く人が、シーンを単位に物語の構成と執筆計画をまとめて管理できるWebアプリです。

システム開発で使う **WBS（作業分解構成図）** の考え方を小説制作に応用しました。作品を章、シーンへと分け、各シーンをそのまま週間計画に割り当てます。

[5枚でわかるNovelBuild（PDF）](docs/presentation/NovelBuild.pdf)　·　[PowerPoint（発表者ノート付き）](https://github.com/KABEfish/NovelBuild-portfolio/raw/refs/heads/main/docs/presentation/NovelBuild.pptx)

## できること

- **物語を整理する**　章やシーンをドラッグで並べ替え、[章末のシーンを独立した幕間にする](docs/workflow.md#章末のシーンを幕間にする)こともできます。シーンに展開や登場人物を紐付け、人物から登場シーンを探せます。
- **執筆予定を立てる**　初稿の期間に合わせてシーンを週ごとに自動配分し、推敲や最終確認に残せる日数をガントチャートで確認できます。
- **ChatGPTから操作する**　「この章立てで登録して」「締切を変えずに初稿を1週間延ばして」と依頼できます。原稿の準備や執筆後の文字数集計も会話から進められます。

[![ガントチャートで初稿、推敲、最終確認の日程を見渡す](docs/screenshots/gantt.png)](docs/workflow.md)

## 設計上の工夫

- **更新ルールの共通化**　Web画面とChatGPTからの操作を同じ処理で受け付け、日程や執筆実績を同じルールで計算します。
- **外部サービスとの連携**　Notionの企画書をもとに決めた章とシーンから、Google Driveに章別のガイドと原稿を生成します。
- **変更の安全性**　日程変更は保存前に差分を確認し、版番号で競合を検出します。変更履歴から直前の操作を取り消せます。

## 使用技術

| 役割 | 技術 |
| --- | --- |
| Web画面 | React、TypeScript、Vinext |
| 実行環境・データ管理 | ChatGPT Sites、Cloudflare Workers、D1、Drizzle ORM |
| 対話操作・外部連携 | ChatGPT、MCP、Notion、Google Drive、Google Docs |

## 詳しく見る

アプリ本体は本人限定で運用しています。公開コードでは、外部サービスに接続せず、サンプルデータで日程変更や取り消しを試せます。

[画面とChatGPTの操作例](docs/workflow.md)　·　[設計と処理の流れ](docs/architecture.md)　·　[公開コードの実行手順とテスト](docs/development.md)　·　[実演台本](docs/demo.md)
