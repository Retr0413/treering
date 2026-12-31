# 目的で動かすテストと探索（e2e）

[e2e](https://github.com/e2e-inc/e2e) は、目的の文を渡すとAIが画面を操作する。通った操作は記録され、次からはAIなしで再生できる。

| | Playwright（`*.spec.mjs`） | e2e（`*.e2e.mjs`） |
| --- | --- | --- |
| 選ぶとき | 短く、変わりにくい操作。迷ったらこちら | 手順が長い、画面がよく変わる、目的で書いたほうが伝わる |

同じ操作を両方で書かない。すでにあるPlaywrightのテストは、頼まれない限り書き直さない。

## 入れる

Node.js 22.22.3以上の22系か、24.8以上が要る。記録と探索は、今使っているAIのログインと利用枠を使うので、入れるときにそれも伝える。

```bash
verify.mjs e2e --agent claude --start "<起動コマンド>" --url <URL>   # Codexなら --agent codex
```

`.verify/` の中で `npm install` を動かす。`e2e init` は使わない（リポジトリの `AGENTS.md` などを書き換える）。

アプリには、`PATH` などを除いて環境変数が渡らない。要るものは、`e2e.config.mjs` の `inheritEnv` に名前を書く。

使い方は、入れた版の `.verify/node_modules/e2e/docs/` で調べる。GitHubの説明には、まだ使えない機能も載っている。

## テストを書いて、記録する

```js
import { test, expect } from 'e2e';

test('3件注文して、真ん中だけ取り消す', async ({ app, agent, screen }) => {
  await app.open('/');
  await agent.act('りんご、みかん、ぶどうを1個ずつ、この順で注文する');
  await expect(screen.getByRole('button', 'ぶどうを取り消す')).toBeVisible();
  await agent.act('みかんの注文だけを取り消す');
  await expect(screen.getByRole('button', 'みかんを取り消す')).toHaveCount(0);
  await expect(screen.getByRole('button', 'りんごを取り消す')).toBeVisible();
  await expect(screen.getByRole('button', 'ぶどうを取り消す')).toBeVisible();
});
```

- 1つの `agent.act` に目的は1つ。後ろに必ず `expect` を置く。無いと記録されない。
- 合否は `expect` で決める。`agent.assert`、`agent.waitFor`、`agent.extract` は毎回AIを使うので、残すテストには書かない。
- 「毎回AIを使うステップです」と出たら、目的を小さく分けるか、画面から読み取らせている値を `params` で渡す。
- 日時など毎回変わる値は、`e2e` の `unique()` で包んで `params` で渡す。
- 記録には、入力した文字がそのまま残る。本物のパスワードや個人情報を入力させない。ログインは `docs/authentication.mdx` のやり方で書く。

`.verify/` の中で一度動かすと、AIが操作して `.e2e/cache/` に記録する。

```bash
E2E_TELEMETRY_DISABLED=1 npx e2e run tests/<操作>.e2e.mjs
```

記録の中の操作が目的どおりかを読み、テストと一緒にコミットする。続けて `verify.mjs check` を動かし、AIなしで通ることを見る。期待する値をわざと変えて落ちることを見るのも、`check` で行う（記録が消えない）。

テストの名前、ファイル名、`agent.act` の文を変えると、記録し直しになる。

## 「画面が記録と合いません」と出たとき

不具合でも、頼まれた画面の変更でも、同じように出る。**先に `playwright-cli` で画面を開き、どちらかを決める。**

- 不具合: 不合格として報告する。記録し直さない。
- 頼まれた変更: 上の `e2e run` で記録し直す。`expect` の期待は変えない。変わった記録は、差分を読んでからコミットする。

`trace.md`（表示に場所が出る）に、止まった操作とそのときの画面がある。

## 不具合を探す

変更が大きいときや、頼まれたときに、条件を確かめ終えてから変更した所の周りを探させる。`.verify/` の中で動かす。

```bash
E2E_TELEMETRY_DISABLED=1 npx e2e explore '注文の入力で、空や0や小数などの変な値を試し、不具合を探す' --max-steps 3
```

- 目的に、見る画面と試すことを書く。消す、送る、払うなど、してはいけないことも書く。
- 数分かかり、記録より多く利用枠を使う。1回の検証で1〜2回にする。
- **指摘は候補として扱う。** 自分で画面で再現できたものだけを報告し、テストに残す。再現できなければ書かない。
- 指摘が無いことを、「できている」の根拠にしない。
