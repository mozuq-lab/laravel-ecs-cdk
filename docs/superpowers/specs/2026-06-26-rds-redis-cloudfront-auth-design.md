# RDS / Redis / CloudFront / 認証 + Low 修正 設計

- 日付: 2026-06-26
- 対象: laravel-ecs-cdk（Laravel を ECS Fargate で動かす CDK プロジェクト）
- ステータス: 承認済み（実装着手）

## 背景・目的

レビューで挙げた High/Medium/Low の指摘に対し、以下を実施する。

- データ揮発・スケール制約の解消（SQLite → RDS、file セッション → Redis）
- TLS / 情報漏えい対策（前段に CloudFront、`/info` を Basic 認証で保護）
- ECR イメージスキャン有効化
- Low 指摘の一括修正（Dockerfile 最適化、config キャッシュ、buildspec / bin / env / ヘルスチェック整理、テスト）

NAT Gateway 数は現状（1）のまま据え置く。

## 決定事項（ユーザー選択）

1. RDS: **MySQL 8.0 / db.t3.micro / 単一AZ / gp3 20GB**
2. キャッシュ/セッション: **ElastiCache for Redis（単一ノード）**
3. DB マイグレーション: **CodePipeline の専用 `Migrate` ステージ（CodeBuild）で実行**。実行可否を選択可能にする。
4. 認証: **`/info` のみ HTTP Basic 認証**（資格情報は Secrets Manager）
5. 前段: **CloudFront**（視聴者 HTTPS）。オリジン保護は **シークレットカスタムヘッダ + ALB リスナールールで 403**。

## アーキテクチャ

```
Viewer ──HTTPS──> CloudFront ──HTTP (X-Origin-Verify: <secret>)──> ALB ──> Fargate(web: nginx+php-fpm)
                                                                              ├─> RDS MySQL (private isolated)
                                                                              └─> ElastiCache Redis (private isolated)
CodePipeline: S3 Source → Build(CodeBuild, ECR push) → Migrate(CodeBuild, VPC, RDS) → Deploy(ECS)
```

### サブネット構成（NetworkConstruct）
- `PUBLIC`: ALB
- `PRIVATE_WITH_EGRESS`: Fargate / Migrate CodeBuild（NAT 経由で ECR pull 等）
- `PRIVATE_ISOLATED`: RDS / Redis

### Construct 構成
- `network.ts`: VPC（2AZ/NAT1）+ 3層サブネット
- `database.ts`（新規）: RDS MySQL、認証情報シークレット、SG（Fargate/Migrate からの 3306 のみ許可）
- `cache.ts`（新規）: ElastiCache Redis、サブネットグループ、SG（Fargate からの 6379 のみ許可）
- `laravel-secrets.ts`: APP_KEY に加え `/info` Basic 認証資格情報（INFO_AUTH_USER/PASSWORD）を生成
- `laravel-service.ts`: Fargate + ALB。env/secrets に DB・Redis・認証情報を注入。ALB のデフォルトアクションを 403 にし、`X-Origin-Verify` 一致時のみ forward
- `cdn.ts`（新規）: CloudFront（ALB オリジン、カスタムヘッダ付与、CACHING_DISABLED + ALL_VIEWER、静的アセットはキャッシュ behavior）
- `pipeline.ts`: Source/Build/Migrate/Deploy。Migrate は VPC 配置 CodeBuild。`RUN_MIGRATIONS` で実行可否制御
- `laravel-ecs-cdk-stack.ts`: 上記を結線、オリジン検証シークレットを生成・共有

## マイグレーション（CodeBuild・選択可能）

- パイプライン: `Source → Build → Migrate → Deploy`
- Migrate 用 CodeBuild（VPC 配置、privileged）が Build 成果物の `imagedefinitions.json` からイメージ URI を取得し、
  `docker run --rm -e DB_* <image> php artisan migrate --force` で適用
- RDS SG は Migrate CodeBuild の SG からの 3306 を許可。DB 認証情報は Secrets Manager から注入
- 単発実行のため Redis ロック不要（`--force` のみ）
- 実行可否:
  - デプロイ時既定: CDK context `runMigrations`（既定 true）→ `RUN_MIGRATIONS` 環境変数の既定値
  - 実行ごと: buildspec が `RUN_MIGRATIONS != true` で no-op。CodeBuild の手動起動時に環境変数上書きで個別制御
- entrypoint は config/route/view キャッシュのみ（migrate は行わない）

## CloudFront / オリジン保護

- Distribution: オリジン = ALB（HTTP:80）、`viewerProtocolPolicy: redirect-to-https`、デフォルト証明書
- デフォルト behavior: `CACHE_POLICY: CACHING_DISABLED`、`ORIGIN_REQUEST_POLICY: ALL_VIEWER`（Cookie/CSRF 透過）
- 静的アセット（`*.css` 等のパス）: キャッシュ有効の behavior を追加（任意・デモ範囲）
- カスタムヘッダ `X-Origin-Verify: <secret>` を付与
- ALB: デフォルトアクションを `fixed-response 403`、`X-Origin-Verify` 一致のリスナールールで TG へ forward
- オリジン検証シークレットは Secrets Manager 生成。CloudFront カスタムヘッダ / ALB ルール双方で同一値を参照（dynamic reference が CloudFront で不可な場合は同期可能な代替に切替）

### Laravel 側（CloudFront 前提）
- `bootstrap/app.php`: `trustProxies(at: '*')`（X-Forwarded-* 信頼、HTTPS/クライアントIP 正常化）
- `SESSION_SECURE_COOKIE=true`

## 認証（/info）

- `app/Http/Middleware/EnsureBasicAuth.php` を追加し `/info` ルートのみ適用
- 資格情報は env（`INFO_AUTH_USER`/`INFO_AUTH_PASSWORD`）。値は Secrets Manager から注入
- 認証失敗時 401 + `WWW-Authenticate: Basic`

## Redis / 環境変数

ECS タスクに注入する env / secrets:

| 種別 | 変数 | 値 |
|------|------|----|
| env | DB_CONNECTION | mysql |
| env | DB_HOST | RDS endpoint |
| env | DB_PORT | 3306 |
| env | DB_DATABASE | laravel |
| secret | DB_USERNAME | RDS secret.username |
| secret | DB_PASSWORD | RDS secret.password |
| env | REDIS_HOST | Redis endpoint |
| env | REDIS_PORT | 6379 |
| env | REDIS_CLIENT | phpredis |
| env | SESSION_DRIVER | redis |
| env | CACHE_STORE | redis |
| env | QUEUE_CONNECTION | redis |
| env | SESSION_SECURE_COOKIE | true |
| secret | APP_KEY | app secret |
| secret | INFO_AUTH_USER / INFO_AUTH_PASSWORD | info auth secret |

- Docker イメージに `phpredis` 拡張を追加

## Low 修正

- Dockerfile: マルチステージ化（composer/build ツールを最終段から除外）、`--no-install-recommends`、レイヤ整理、SQLite 撤去、phpredis 追加、entrypoint 採用
- config/route/view キャッシュ: entrypoint で env 確定後に実行
- buildspec: タグ運用整理（冗長な処理を削減）
- bin/laravel-ecs-cdk.ts: `env` を `CDK_DEFAULT_ACCOUNT/REGION` で指定
- ヘルスチェック一本化: 独自 `/health`（HealthController）を廃し Laravel 標準 `/up` を使用。nav 更新
- .env.example: mysql/redis 構成へ更新
- テスト: RDS/Redis/CloudFront/リスナールール/Migrate ステージ/Basic 認証分を追加・更新

## コミット分割

1. `feat(infra): ElastiCache Redis を追加（セッション/キャッシュ）`
2. `feat(infra): RDS MySQL を追加し SQLite から移行`
3. `feat(cicd): パイプラインに DB マイグレーションステージを追加（実行可否を選択可能）`
4. `feat(infra): CloudFront をフロントに追加しオリジンを保護`
5. `feat(auth): /info を Basic 認証で保護`
6. `feat(infra): ECR イメージスキャンを有効化`
7. `refactor(docker): Dockerfile マルチステージ化と config キャッシュ整理`
8. `chore: buildspec/bin/env/ヘルスチェックを整理`
9. `test: 新インフラ構成のテストを追加・更新`

## 検証方針

- 各 CDK 変更後に `npx cdk synth` でテンプレート生成を確認
- `npx jest` でユニットテスト
- PHP は構文チェック（`php -l`）が可能な範囲で確認。デプロイ・実機動作確認は対象外
</content>
</invoke>
