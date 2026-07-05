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

```
Viewer ──HTTPS──> CloudFront ──HTTP(X-Origin-Verify)──> ALB ──> Fargate(web)
                                                                  ├─> RDS MySQL
                                                                  └─> ElastiCache Redis
```

## 前提条件

- Node.js (v18+)
- Docker
- AWS CLI (設定済みであること)
- AWS CDK Toolkit (`npm install -g aws-cdk`)

## セットアップ

1. 依存関係のインストール
   ```bash
   npm install
   ```

2. Laravelプロジェクトの依存関係インストール (ローカル開発用)
   ```bash
   cd laravel
   composer install
   cd ..
   ```

## ローカルでの動作確認

Dockerを使用してローカルでアプリケーションを起動できます。本番同様に RDS/Redis を参照する設計のため、
単体での簡易確認時は array ドライバ等で外部依存を回避できます。

```bash
# イメージのビルド
docker build -t laravel-local ./laravel

# コンテナの起動（依存サービス無しで起動確認する例）
docker run -d -p 8081:80 \
  -e APP_KEY=base64:$(openssl rand -base64 32) \
  -e APP_ENV=production \
  -e SESSION_DRIVER=array -e CACHE_STORE=array -e DB_CONNECTION=sqlite \
  --name laravel-app laravel-local
```

ブラウザで `http://localhost:8081` にアクセスしてください。
（Todo など DB/Redis を使う機能を試す場合は MySQL/Redis を起動し、対応する環境変数を渡してください）

## デプロイ手順

### 1. インフラストラクチャのデプロイ

CDKを使用してAWSリソースをデプロイします。

```bash
npx aws-cdk deploy
```

デプロイが完了すると、以下の出力が表示されます。
- `LaravelEcsCdkStack.DistributionDomainName`: アプリケーションの URL (CloudFront)
- `LaravelEcsCdkStack.SourceBucketName`: ソースコードアップロード用のS3バケット名
- `LaravelEcsCdkStack.AppSecretArn`: 自動生成されたLaravelアプリケーション用シークレット

> **オリジン保護**: ALB は CloudFront が付与するシークレットヘッダを持つリクエストのみ転送します。
> ALB の DNS へ直接アクセスすると 403 になります。必ず CloudFront のURLを使用してください。

### 2. アプリケーションのデプロイ (パイプライン始動)

ソースコードをZip圧縮してS3にアップロードすることで、CodePipelineがトリガーされます。

```bash
# ソースZipを作成（vendor/node_modules等は除外される）
./scripts/create-source-zip.sh

# S3にアップロード (バケット名はCDK出力のものに置き換えてください)
aws s3 cp source.zip s3://<SourceBucketName>/source.zip
```

パイプラインは `Source → Build → Migrate → Deploy` の順で実行されます。
完了後、CloudFront のURLにアクセスして動作を確認してください。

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

## テスト

```bash
npm test
```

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
