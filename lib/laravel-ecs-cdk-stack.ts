import * as cdk from 'aws-cdk-lib';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import { Construct } from 'constructs';
import { NetworkConstruct } from './constructs/network';
import { CacheConstruct } from './constructs/cache';
import { DatabaseConstruct } from './constructs/database';
import { LaravelServiceConstruct } from './constructs/laravel-service';
import { LaravelSecretsConstruct } from './constructs/laravel-secrets';
import { PipelineConstruct } from './constructs/pipeline';

export interface LaravelEcsCdkStackProps extends cdk.StackProps {
  /**
   * プロジェクト名（タグ付けに使用）
   * @default 'laravel-ecs'
   */
  projectName?: string;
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
    const secrets = new LaravelSecretsConstruct(this, 'Secrets');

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
      },
      // 機密情報はSecrets Managerから取得
      secrets: {
        APP_KEY: ecs.Secret.fromSecretsManager(secrets.appSecret, 'APP_KEY'),
        DB_USERNAME: ecs.Secret.fromSecretsManager(database.secret, 'username'),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(database.secret, 'password'),
      },
    });

    // Fargate サービスから Redis / RDS への接続を許可
    cache.allowFrom(laravelService.service);
    database.allowFrom(laravelService.service, 'Allow MySQL from Fargate');

    // CI/CD層
    // runMigrations は `-c runMigrations=false` で無効化できる（既定: 有効）
    const runMigrations = this.node.tryGetContext('runMigrations') !== 'false';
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
