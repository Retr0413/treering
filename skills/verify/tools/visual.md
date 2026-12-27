# 見た目の比較（visual）

Playwrightに入っている画像比較を使う。追加のインストールは要らない。

1. 大事な画面だけを選ぶ。1つの操作につき1〜2枚。全部の画面は撮らない。
2. 操作のテストの中に、画面が落ち着いた後の1行を足す。

   ```js
   await expect(page).toHaveScreenshot('order-list.png', { mask: [page.getByTestId('today')] });
   ```

   日付、時刻、乱数、広告など、毎回変わる所は `mask` で隠す。
3. スマホの幅も大事なら、同じテストの中で `await page.setViewportSize({ width: 390, height: 844 })` にしてもう1枚撮る。
4. `.verify/` の中で `npx playwright test <テスト> --update-snapshots` を動かし、最初の画像を作る。**作った画像を自分で開き、崩れていないことを見る。** 崩れた画面を正しい見本にしない。
5. 画像はテストと一緒にコミットする。

落ちたときは、`results/` の差分画像を開く。今回の依頼で変えた見た目なら、差分を人に見せて確認してから画像を作り直す。心当たりの無い差分は、不合格として報告する。

画像はOSごとに文字の形が変わり、別の名前で保存される。CIでも比べるなら、CIと同じOS（Playwright公式のDockerイメージなど）で見本を作る。
