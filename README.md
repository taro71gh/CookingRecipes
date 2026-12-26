# レシピ帳

自分用の料理レシピ記録アプリ。ビルド不要の静的サイトで、GitHub Pages で動く。

- レシピ(材料・作り方・タグ・写真・メモ)の記録と検索
- 「いつ作ったか」とひとことの記録
- オフラインでも閲覧・編集できる
- 非公開リポジトリを使った端末間の同期(任意)

## リポジトリは2つ使う

| リポジトリ | 公開範囲 | 中身 |
| --- | --- | --- |
| このリポジトリ | Public | アプリ本体だけ。レシピは入らない |
| `recipes-data` など | **Private** | `recipes.json` と `photos/` |

無料プランの GitHub Pages は公開リポジトリでしか使えないため、本体とデータを分けている。
アプリのURLは誰でも開けるが、トークンがなければレシピは見えない。

## 公開する

1. GitHub に Public リポジトリを作って push する
2. Settings → Pages → Deploy from a branch で `main` / `/ (root)` を選ぶ
3. `https://<ユーザー名>.github.io/<リポジトリ名>/` を開く

## 同期を設定する(端末ごとに1回)

1. Private リポジトリを作る(空でよい)
2. [Fine-grained token](https://github.com/settings/personal-access-tokens/new) を作る
   - Repository access: **Only select repositories** で上のリポジトリだけを選ぶ
   - Permissions → Repository permissions → Contents: **Read and write**
3. アプリの「設定」にリポジトリ名とトークンを入力する

トークンはブラウザの localStorage に保存される。端末をなくしたら GitHub 側でトークンを削除する。
期限が切れたら「同期をやめる」→ 新しいトークンでつなぎ直す(レシピは消えない)。

## 知っておくこと

- 同じレシピを2台で同時に編集すると、後から保存した方が残る。以前の内容はデータ用リポジトリの履歴から取り出せる
- 削除したレシピの写真は、データ用リポジトリの `photos/` に残る

## 手元で動かす

ファイルを直接開くと動かないので、サーバー経由で開く。

```
npx http-server -c-1
```
