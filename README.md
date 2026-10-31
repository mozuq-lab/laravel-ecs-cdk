# Laravel ECS CDK Project

AWS CDKを使用して、LaravelアプリケーションをAmazon ECS (Fargate) 上で実行するためのプロジェクトです。
前段に CloudFront を配置し、CodePipeline による CI/CD パイプラインも構築します。

## アーキテクチャ

- **CDN / TLS**: Amazon CloudFront（視聴者は HTTPS、オリジンへはシークレットカスタムヘッダで保護）
- **Compute**: Amazon ECS (Fargate)
- **Network**: VPC (2 AZ) / 3層サブネット（public / egress / isolated）、ALB
- **Database**: Amazon RDS for MySQL (db.t3.micro, 単一AZ)
- **Cache / Session / Queue**: Amazon ElastiCache for Redis
- **CI/CD**: AWS CodePipeline (Source → Build → Migrate → Deploy), CodeBuild, ECR, S3
- **Web Server**: Nginx + PHP-FPM (Supervisor管理)
- **Runtime**: Laravel 13 / PHP 8.5

```
Viewer ──HTTPS──> CloudFront ──HTTP(X-Origin-Verify)──> ALB ──> Fargate(web)
                                                                  ├─> RDS MySQL
                                                                  └─> ElastiCache Redis
```

## 前提条件

- Node.js (v22.12+、Docker の frontend 段階では v24 を使用)
- PHP 8.5 / Composer 2（Laravel をローカルで開発・テストする場合）
- Docker
- AWS CLI (設定済みであること)
- AWS CDK Toolkit (`npm install -g aws-cdk`)

## セットアップ

1. 依存関係のインストール
   ```bash
   npm ci
   ```

2. Laravelプロジェクトの依存関係インストール (ローカル開発用)
   ```bash
   cd laravel
   composer install
   npm ci
   test -f .env || cp .env.example .env
   php artisan key:generate
   cd ..
   ```

   `.env.example` は MySQL / Redis を使用します。ローカルでアプリを起動する場合は接続先を設定し、DB の準備後に `php artisan migrate` を実行してください。

## ローカルでの動作確認

Dockerを使用してローカルでアプリケーションを起動できます。次の例は一時 SQLite と file セッションを明示的に用意する簡易確認用です。本番の RDS / Redis 構成や Migrate ステージは変更しません。

```bash
# Fargate / CodeBuild と同じアーキテクチャでビルド
docker build --platform linux/amd64 -t laravel-local ./laravel

# コマンド引数は entrypoint からそのまま実行される
APP_KEY=$(docker run --rm laravel-local php artisan key:generate --show --no-ansi)

# コンテナの起動（localhost の HTTP 確認用）
docker run -d -p 8081:80 \
  -e APP_KEY="$APP_KEY" -e APP_ENV=local -e APP_DEBUG=false \
  -e DB_CONNECTION=sqlite -e DB_DATABASE=/var/www/html/database/local.sqlite \
  -e SESSION_DRIVER=file -e CACHE_STORE=file -e QUEUE_CONNECTION=sync \
  -e INFO_AUTH_USER=demo -e INFO_AUTH_PASSWORD=local-demo-password \
  --name laravel-app laravel-local

# イメージにはDBを焼き込まないため、ローカル用DBだけを明示的に作成
docker exec laravel-app sh -c \
  'touch database/local.sqlite && chown -R www-data:www-data database && php artisan migrate --force'
```

ブラウザで `http://localhost:8081` にアクセスしてください。
`/info` は上記のローカル用資格情報 `demo` / `local-demo-password` で確認できます。SQLite とセッションはこのコンテナの交換で消えます。MySQL / Redis 自体を確認する場合は別途起動し、対応する環境変数を渡してください。

Vite は Docker の frontend 段階で lockfile に従ってビルドされます。PHP の vendor / runtime 段階も同じ PHP 8.5 を使い、最終イメージには Composer / npm を含めません。通常起動時は注入された環境変数でキャッシュを生成し、マイグレーション等の引数がある場合はそのコマンドを実行します。

## デプロイ手順

### 1. インフラストラクチャのデプロイ

CDKを使用してAWSリソースをデプロイします。

```bash
npx aws-cdk deploy
```

デプロイが完了すると、以下の出力が表示されます。
- `LaravelEcsCdkStack.DistributionDomainName`: アプリケーションの URL (CloudFront)
- `LaravelEcsCdkStack.SourceBucketName`: ソースコードアップロード用のS3バケット名
- `LaravelEcsCdkStack.AppSecretArn`: 使用するLaravelアプリケーション用シークレット

> **オリジン保護**: ALB は CloudFront が付与するシークレットヘッダを持つリクエストのみ転送します。
> ALB の DNS へ直接アクセスすると 403 になります。必ず CloudFront のURLを使用してください。

### APP_KEY の再利用・環境ごとの Secret 名

このスタックが作成・管理している APP_KEY を通常更新する場合は、`existingAppSecretArn` を指定しません。名前や prefix も変更しなければ、既存の APP_KEY とリソースの識別子を維持します。

`existingAppSecretArn` は、新規スタックから、または既に外部参照を使用しているスタックから、**このスタックが管理していない Secret** を参照するための設定です。末尾の6文字を含む完全な ARN を指定します。

```bash
npx aws-cdk deploy -c existingAppSecretArn='arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:shared/laravel-app-key-AbCdEf'
```

> **管理中の Secret 自身の ARN へ直接切り替えないでください。** `existingAppSecretArn` を設定すると、その APP_KEY Secret の管理リソースがテンプレートから除外されます。既定の `DeletionPolicy: Delete` のまま更新すると、参照先にした Secret 自体が削除されます。鍵を失うと、以後のタスク起動や既存の暗号化データの復号に支障が出ます。管理中の Secret を外部参照に移す場合は、次の2段階の手順を使用します。

#### 管理中の APP_KEY Secret を外部参照へ移す場合

1. **先に保持ポリシーだけを反映します。** `existingAppSecretArn` は、`cdk.json` 等の context も含めて未指定のままにします。`lib/constructs/laravel-secrets.ts` の `AppSecret` 定義だけを次のように変更します。Secret の名前・prefix・論理IDは変更しません。

   ```typescript
   removalPolicy: cdk.RemovalPolicy.RETAIN,
   ```

   ```bash
   npx aws-cdk deploy
   aws cloudformation get-template --stack-name LaravelEcsCdkStack --template-stage Original
   ```

   デプロイ完了後、返された**デプロイ済みテンプレート**の `SecretsAppSecretDB1DBDCA` に、`DeletionPolicy: Retain` と `UpdateReplacePolicy: Retain` が設定されていることを確認します。既存の `AppSecretArn` 出力も控えます。`cdk synth` の結果だけを確認して次へ進んではいけません。

2. **別の更新で ARN 参照へ切り替えます。** 手順1の保持ポリシーが反映されたことを確認してから、控えた完全な ARN を指定します。`appSecretName` は指定せず、既存の `secretNamePrefix` は維持します。

   ```bash
   # 手順1で控えた AppSecretArn に置き換える
   APP_SECRET_ARN='arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:laravel/app-secrets-AbCdEf'
   npx aws-cdk deploy -c existingAppSecretArn="$APP_SECRET_ARN"
   ```

   管理リソースはスタックから外れますが、手順1で適用した `Retain` により Secret の実体と APP_KEY は残ります。以後も同じ `existingAppSecretArn` 設定を維持してください。移行後にコードの既定ポリシーを `DESTROY` に戻しても、管理外になった APP_KEY Secret には適用されません。

**この2段階を1回のデプロイにまとめないでください。** 保持ポリシーを実環境へ反映する前に ARN 参照へ切り替えると、元の `Delete` が適用されます。削除済みの鍵をこの手順で復元することはできません。[CloudFormation の DeletionPolicy 仕様](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)を参照してください。

#### 環境ごとの名前指定

APP_KEY を再利用しても `/info` の認証 Secret は独立して作成します。環境別の名前が必要な場合は `secretNamePrefix` を併用できます。

```bash
# 新規 APP_KEY: laravel-staging/app-secrets、認証情報: laravel-staging/info-auth
npx aws-cdk deploy -c secretNamePrefix=laravel-staging

# APP_KEY は完全な名前を指定し、認証情報には prefix を使用
npx aws-cdk deploy -c appSecretName=myapp/staging/key -c secretNamePrefix=laravel-staging
```

`existingAppSecretArn` と `appSecretName` は同時指定できません。`secretNamePrefix` はどちらとも併用できます。既存 ARN の参照は CloudFormation のリソース import ではなく、外部の Secret を参照する設定です。

### 2. アプリケーションのデプロイ (パイプライン始動)

ソースコードをZip圧縮してS3にアップロードすることで、CodePipelineがトリガーされます。

```bash
# ソースZipを作成（認証情報・依存関係・DB・実行時状態は除外される）
./scripts/create-source-zip.sh

# S3にアップロード (バケット名はCDK出力のものに置き換えてください)
aws s3 cp source.zip s3://<SourceBucketName>/source.zip
```

パイプラインは `Source → Build → Migrate → Deploy` の順で実行されます。
完了後、CloudFront のURLにアクセスして動作を確認してください。

配布イメージは `build-<ビルド番号>` を使用します。互換用の `latest` も同じビルドから公開しますが、Migrate / Deploy は build-N の URI を参照します。ビルド失敗時はどちらのタグも公開しません。ソース Zip は `.env` 類（`.env.example` を除く）、認証ファイル、秘密鍵、DB、依存関係、実行時データ、生成済みアセット、シンボリックリンクを除外します。

> **重要（初回デプロイ）**: マイグレーションはこのパイプラインの **Migrate ステージでのみ** 実行されます。
> `cdk deploy`（手順1）単体ではマイグレーションは走らないため、手順2のパイプラインを一度実行するまでは
> DB スキーマが存在しません。ヘルスチェック `/up` は通りますが、DB を参照するページ（`/todos` 等）は
> `Base table ... doesn't exist` で 500 になります。**手順1の直後に必ず手順2を実行してください。**

### データベースマイグレーション

マイグレーションはパイプラインの **Migrate ステージ**（VPC 内の CodeBuild）でビルド済みイメージを用いて
`php artisan migrate --force` として実行されます。実行可否は以下で制御できます。

- **デプロイ時の既定値**: `runMigrations` コンテキスト（既定 `true`）
  ```bash
  # マイグレーションを実行しない構成でデプロイ
  npx aws-cdk deploy -c runMigrations=false
  ```
- **実行ごとの上書き**: Migrate の CodeBuild プロジェクトを手動起動する際に、環境変数
  `RUN_MIGRATIONS` を上書きすれば、再デプロイ無しで個別に ON/OFF できます。
  （`RUN_MIGRATIONS` が `true` 以外の場合、Migrate ステージは何もせず成功します）

### /info の認証

`/info` は HTTP Basic 認証で保護されています。資格情報は Secrets Manager の
`laravel/info-auth`（`INFO_AUTH_USER` / `INFO_AUTH_PASSWORD`）に自動生成されます。

## トラブルシューティング

### スタックの削除（cdk destroy）

`npx aws-cdk destroy` でこのスタックが管理するリソースを削除できます。Secret（`laravel/app-secrets` 等）も
`RemovalPolicy.DESTROY`（デモ用途の設定）のため削除対象です。
ただし `existingAppSecretArn` で参照した外部 Secret はこのスタックの削除対象にはなりません。

> **注意**: CloudFormation の既定の Secret 削除は `ForceDeleteWithoutRecovery` を使用します。`cdk destroy` やテンプレートから除外する更新に、復旧猶予があると考えないでください。保持したい APP_KEY は、削除・管理外移行より前の別デプロイで `Retain` に変更する必要があります。[AWS公式資料](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)

### 再デプロイ時のリソース衝突（`already scheduled for deletion` / CIDR 競合）

過去のデプロイ／削除の残骸があると、**新規作成・作り直し**時に次のような衝突が起きることがあります。

- **Secret の名前予約**: 手動で復旧猶予付きの削除を予約した Secret は、復旧期間中も
  名前が予約されます。同名を宣言する新しいスタックを作り直すと
  `already scheduled for deletion`（RETAIN で残存している場合は `already exists`）で失敗することがあります。
- **サブネット CIDR 競合**: 旧スタックが生存したまま新スタックを作ると、VPC サブネットの CIDR が競合します。

> **注意**: これらが必要なのは「**新規作成 / 失敗後の作り直し**」の場合だけです。
> 既存の健全なスタックを `cdk deploy` で**更新**する場合は、同一スタックが所有者なので衝突しません。

APP_KEY を再利用する場合は残存 Secret を削除せず、外部参照の設定を使用してください。削除予約中なら先に Secrets Manager で復旧する必要があります。以下は、既存のデータや鍵を再利用せず初期化する場合だけの手順です。権限のあるロール（`cloudformation:*` / `secretsmanager:DeleteSecret` を持つスイッチロール等）で実行します。

```bash
# 1) 旧スタックが失敗状態なら削除（← サブネット CIDR 競合もこれで解消）
aws cloudformation describe-stacks --stack-name LaravelEcsCdkStack \
  --query 'Stacks[0].StackStatus' --output text
# ROLLBACK_COMPLETE / CREATE_FAILED / DELETE_FAILED 等なら:
aws cloudformation delete-stack --stack-name LaravelEcsCdkStack
aws cloudformation wait stack-delete-complete --stack-name LaravelEcsCdkStack

# 2) 初期化してよいと確認済みの、予約中／残存 Secret だけを削除
for s in laravel/app-secrets laravel/info-auth; do
  aws secretsmanager delete-secret --secret-id "$s" \
    --force-delete-without-recovery 2>/dev/null || true
done

# 3) デプロイ
npx aws-cdk deploy
```

> この初期化例の `--force-delete-without-recovery` は復旧できない削除です。手動の `delete-secret` でこのフラグを指定しない場合は 7〜30 日の復旧猶予付き削除となり、その間は名前が予約されます。強制削除も非同期のため、同名での再作成が可能になるまで待つ必要がある場合があります。
>
> `laravel/app-secrets` を削除すると次回デプロイで **APP_KEY が再生成**され、既存の暗号化データ／
> セッションは無効になります（初回のやり直しなら問題ありません）。

## テスト

```bash
npm run build
npm test -- --runInBand
cd laravel
composer install
composer test
npm ci
npm run build
```

PHPUnit は専用の APP_KEY、メモリ内 SQLite、array セッションを使用します。これらのテストは本番の RDS / Redis 接続を検証するものではありません。Laravel 13 ではセッションの保存形式を JSON に変更しているため、旧 PHP シリアライズ形式のセッションは再作成が必要です。

Docker が動作する環境では、リポジトリのルートで `npm run test:container` を実行できます。一時イメージ／コンテナで MySQL・Redis 拡張、Migrate 用の引数処理、明示的な SQLite fixture、`/up`、Basic 認証、ビルド済みアセット、Laravel / Nginx のログ転送を確認して後片付けします。

依存監査は、ルートと `laravel/` の各 `npm audit`、および `laravel/` の `composer audit --locked` で確認できます。2026-10-31 時点で PHP と frontend は 0 件、ルートは high / critical 0 件です。ルートには `deepmerge`・`glob`・`minimatch` の上流の修正状況／互換範囲に由来する moderate / low の指摘が残っています。

## ディレクトリ構成

- `bin/`: CDKのエントリーポイント
- `lib/`: CDKスタック定義 (インフラストラクチャコード)
    - `constructs/`: Network / Cache(Redis) / Database(RDS) / LaravelService / Cdn(CloudFront) / Pipeline / Secrets
- `laravel/`: Laravelアプリケーションコード
    - `Dockerfile`: コンテナ定義（マルチステージ）
    - `buildspec.yml`: CodeBuild定義
    - `docker/`: entrypoint / supervisor / php-fpm 設定
    - `nginx/`: Nginx設定
- `docs/superpowers/specs/`: 設計ドキュメント
