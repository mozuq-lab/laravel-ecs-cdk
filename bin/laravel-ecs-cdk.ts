#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { LaravelEcsCdkStack } from '../lib/laravel-ecs-cdk-stack';

const app = new cdk.App();

new LaravelEcsCdkStack(app, 'LaravelEcsCdkStack', {
  // プロジェクト名（全リソースに Project タグとして適用）
  projectName: 'laravel-ecs',
  existingAppSecretArn: app.node.tryGetContext('existingAppSecretArn'),
  appSecretName: app.node.tryGetContext('appSecretName'),
  secretNamePrefix: app.node.tryGetContext('secretNamePrefix'),

  // 環境非依存（単一テンプレートを任意のアカウント/リージョンへデプロイ可能）。
  // AZ は CloudFormation の Fn::GetAZs で解決されるため、合成時に EC2 への問い合わせを行わない。
  // 特定のアカウント/リージョンに固定したい場合は、以下を有効化する:
  //   env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
});
