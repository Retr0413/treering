# treering

使うほど育つ、AIのための検証ハーネス。

Claude CodeとCodexから呼び出して、Webアプリの変更が頼まれたとおりに動くかを、実際のブラウザで確かめる。確かめるたびに、木の年輪（tree ring）のように、プロジェクトの検証ノートとPlaywrightのテストが1つずつ増えていく。

- 一度確かめた操作はテストに残り、次からはAIなしで動く
- 決まりや起動方法はノートに残り、Claude CodeとCodexの両方が使う
- ノートは普通のファイルなので、差分を見て、Gitで戻せる

## 入れ方

```sh
git clone https://github.com/Retr0413/treering.git
```

使いたいリポジトリの中で、`skills/verify` をコピーする。

```sh
# Claude Code
mkdir -p .claude/skills && cp -R <cloneした場所>/skills/verify .claude/skills/
# Codex
mkdir -p .agents/skills && cp -R <cloneした場所>/skills/verify .agents/skills/
```

要るもの: Node.js 20.11以上、Git。Playwrightは初回に `.verify/` の中へ入り、プロジェクトの依存には混ざらない。

## 使い方

| | Claude Code | Codex |
| --- | --- | --- |
| 変更を確かめる | `/verify` | `$verify` |
| Issueの条件で確かめる | `/verify #12` | `$verify #12` |
| 操作を1つ覚えさせる | `/verify 注文して取り消すまでを残して` | `$verify 注文して取り消すまでを残して` |

Codexは、既定の保護された環境ではブラウザを開けない。承認を求められたら許可する。承認を求めない設定（`--ask-for-approval never`）では、画面の確認が「分からない」になる。

残したテストだけなら、AIなしで動かせる。CIでもこれを使う。

```sh
node .claude/skills/verify/scripts/verify.mjs check --all
```

## 育つもの

```text
.verify/
  app.md                 起動、データ、ログインで知っておくこと。使う道具
  playwright.config.mjs  起動コマンドとURL
  flows/                 大事な操作。関係するコードの場所と、テストの場所
  rules/                 プロダクトの決まり。出どころ付き。人が確認してから入れる
  tests/                 Playwrightのテスト
```

## 仕組み

手順はAIが進める。間違えやすい所だけを、小さなプログラム `verify.mjs` が見る。

- `recall`: 変更したファイルから、関係する操作だけを選ぶ。決まりは説明だけを出す
- `check`: 残したテストを動かし、次のものを「まだ終わっていないこと」として出す
  - 落ちたテスト、スキップ、不安定なテスト
  - どの操作にも入っていない変更（覚え忘れ）
  - ノートの不備（出どころの無い決まり、無くなったテストなど）
- `check` は、前からある期待値や決まりが変わったことも知らせる。基準をゆるめてよいかは、人が決める

`check` を動かすのもAIなので、手順を飛ばすことを完全には防げない。確実にしたいときは、CIで `check --all` を動かす。

## 道具

説明だけが最初から入っている。当てはまったときに手順書を開き、初めて使うときは入れてよいかを聞く。

| 道具 | 使うとき | 手順書 |
| --- | --- | --- |
| visual | デザインやレイアウトを変えた | ある |
| a11y（axe-core） | フォームやボタンを足した | まだ |
| api（Schemathesis） | APIの定義があり、APIを変えた | まだ |

## 開発

`npm test` で `verify.mjs` のテストを動かす。`example/` は試すための小さな注文アプリ（`npm start`、http://127.0.0.1:4310）。

## ライセンス

[MIT](LICENSE)
