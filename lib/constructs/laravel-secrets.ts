import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';

export interface LaravelSecretsConstructProps {
  /**
   * シークレット名のプレフィックス
   * @default 'laravel'
   */
  secretNamePrefix?: string;
}

export class LaravelSecretsConstruct extends Construct {
  public readonly appSecret: secretsmanager.Secret;
  public readonly infoAuthSecret: secretsmanager.Secret;

  constructor(scope: Construct, id: string, props: LaravelSecretsConstructProps = {}) {
    super(scope, id);

    const { secretNamePrefix = 'laravel' } = props;

    // Laravelアプリケーション用シークレット
    // APP_KEY, DB接続情報などを格納
    this.appSecret = new secretsmanager.Secret(this, 'AppSecret', {
      secretName: `${secretNamePrefix}/app-secrets`,
      description: 'Laravel application secrets (APP_KEY, DB credentials, etc.)',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({}),
        generateStringKey: 'APP_KEY',
        passwordLength: 32,
        excludePunctuation: true,
      },
      removalPolicy: cdk.RemovalPolicy.RETAIN, // 機密情報は削除しない
    });

    // /info の Basic 認証用シークレット（ユーザー名固定・パスワード自動生成）
    this.infoAuthSecret = new secretsmanager.Secret(this, 'InfoAuthSecret', {
      secretName: `${secretNamePrefix}/info-auth`,
      description: 'Basic auth credentials for /info endpoint',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ INFO_AUTH_USER: 'admin' }),
        generateStringKey: 'INFO_AUTH_PASSWORD',
        passwordLength: 24,
        excludePunctuation: true,
      },
    });
  }
}
