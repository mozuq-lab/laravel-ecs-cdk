import * as cdk from 'aws-cdk-lib';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { NetworkConstruct } from './constructs/network';
import { CacheConstruct } from './constructs/cache';
import { DatabaseConstruct } from './constructs/database';
import { LaravelServiceConstruct } from './constructs/laravel-service';
import { LaravelSecretsConstruct } from './constructs/laravel-secrets';
import { CdnConstruct } from './constructs/cdn';
import { PipelineConstruct } from './constructs/pipeline';

export interface LaravelEcsCdkStackProps extends cdk.StackProps {
  /**
   * プロジェクト名（タグ付けに使用）
   * @default 'laravel-ecs'
   */
  projectName?: string;
  /** APP_KEY を含む既存シークレットの完全 ARN。appSecretName とは同時指定不可。 */
  existingAppSecretArn?: string;
  /** 新規作成する APP_KEY シークレットの完全名。 */
  appSecretName?: string;
  /** /info 認証用と、完全名を指定しない新規 APP_KEY 用シークレットの namespace。 */
  secretNamePrefix?: string;
}

export class LaravelEcsCdkStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: LaravelEcsCdkStackProps = {}) {
    super(scope, id, props);

    const { projectName = 'laravel-ecs' } = props;

    // 全リソースに共通タグを適用
    cdk.Tags.of(this).add('Project', projectName);

    // ネットワーク層
    const network = new NetworkConstruct(this, 'Network', {
      maxAzs: 2,
      natGateways: 1, // デモ用のコスト削減
    });

    // キャッシュ層（Redis: セッション/キャッシュ/キュー）
    const cache = new CacheConstruct(this, 'Cache', {
      vpc: network.vpc,
    });

    // データベース層（RDS MySQL）
    const database = new DatabaseConstruct(this, 'Database', {
      vpc: network.vpc,
    });

    // シークレット層
    const secrets = new LaravelSecretsConstruct(this, 'Secrets', {
      existingAppSecretArn: props.existingAppSecretArn,
      appSecretName: props.appSecretName,
      secretNamePrefix: props.secretNamePrefix,
    });

    // オリジン保護用シークレット（CloudFront カスタムヘッダ ⇔ ALB リスナールールで共有）
    const originVerifySecret = new secretsmanager.Secret(this, 'OriginVerifySecret', {
      description: 'Shared secret header value between CloudFront and ALB',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({}),
        generateStringKey: 'headerValue',
        passwordLength: 32,
        excludePunctuation: true,
      },
    });
    const originVerifyHeaderName = 'X-Origin-Verify';
    const originVerifyHeaderValue = originVerifySecret
      .secretValueFromJson('headerValue')
      .unsafeUnwrap();

    // アプリケーション層
    const laravelService = new LaravelServiceConstruct(this, 'Laravel', {
      vpc: network.vpc,
      cpu: 512,
      memoryLimitMiB: 1024,
      desiredCount: 1,
      // 非機密の環境変数
      environment: {
        APP_NAME: 'Laravel',
        APP_ENV: 'production',
        APP_DEBUG: 'false',
        LOG_CHANNEL: 'stderr',
        LOG_LEVEL: 'warning',
        // データベースは RDS MySQL
        DB_CONNECTION: 'mysql',
        DB_HOST: database.endpointAddress,
        DB_PORT: database.port,
        DB_DATABASE: database.databaseName,
        // セッション/キャッシュ/キューは Redis に集約（スケールアウト対応）
        SESSION_DRIVER: 'redis',
        CACHE_STORE: 'redis',
        QUEUE_CONNECTION: 'redis',
        REDIS_CLIENT: 'phpredis',
        REDIS_HOST: cache.endpointAddress,
        REDIS_PORT: '6379',
        // CloudFront(HTTPS) 経由のためセキュア Cookie を有効化
        SESSION_SECURE_COOKIE: 'true',
      },
      // 機密情報はSecrets Managerから取得
      secrets: {
        APP_KEY: ecs.Secret.fromSecretsManager(secrets.appSecret, 'APP_KEY'),
        DB_USERNAME: ecs.Secret.fromSecretsManager(database.secret, 'username'),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(database.secret, 'password'),
        // /info の Basic 認証資格情報
        INFO_AUTH_USER: ecs.Secret.fromSecretsManager(secrets.infoAuthSecret, 'INFO_AUTH_USER'),
        INFO_AUTH_PASSWORD: ecs.Secret.fromSecretsManager(secrets.infoAuthSecret, 'INFO_AUTH_PASSWORD'),
      },
      // オリジン保護（CloudFront からのみ ALB へ到達可能にする）
      originVerifyHeaderName,
      originVerifyHeaderValue,
    });

    // CDN 層（CloudFront を ALB の前段に配置）
    const cdn = new CdnConstruct(this, 'Cdn', {
      loadBalancer: laravelService.loadBalancer,
      originVerifyHeaderName,
      originVerifyHeaderValue,
    });

    // Fargate サービスから Redis / RDS への接続を許可
    cache.allowFrom(laravelService.service);
    database.allowFrom(laravelService.service, 'Allow MySQL from Fargate');

    // CI/CD層
    // runMigrations は `-c runMigrations=false`（文字列）や cdk.json の "runMigrations": false（boolean）で
    // 無効化できる（既定: 有効）。tryGetContext は値の型が文字列/真偽値どちらもあり得るため String() で正規化する。
    const runMigrations = String(this.node.tryGetContext('runMigrations')) !== 'false';
    const pipeline = new PipelineConstruct(this, 'Pipeline', {
      repository: laravelService.repository,
      service: laravelService.service,
      vpc: network.vpc,
      database: {
        host: database.endpointAddress,
        port: database.port,
        name: database.databaseName,
        secret: database.secret,
      },
      runMigrations,
    });

    // Migrate ステージの CodeBuild から RDS への接続を許可
    database.allowFrom(pipeline.migrateProject, 'Allow MySQL from migrate CodeBuild');

    // 出力
    new cdk.CfnOutput(this, 'DistributionDomainName', {
      value: `https://${cdn.distribution.distributionDomainName}`,
      description: 'CloudFront distribution URL (application entry point)',
    });

    new cdk.CfnOutput(this, 'SourceBucketName', {
      value: pipeline.sourceBucket.bucketName,
      description: 'S3 bucket for source code uploads',
    });

    new cdk.CfnOutput(this, 'AppSecretArn', {
      value: secrets.appSecret.secretArn,
      description: 'Secrets Manager ARN for Laravel application secrets',
    });
  }
}
