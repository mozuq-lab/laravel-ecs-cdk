import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';

export interface LaravelSecretsConstructProps {
  /** APP_KEY を含む既存シークレットの完全 ARN（末尾の6文字を含む）。 */
  existingAppSecretArn?: string;
  /** 新規作成する APP_KEY シークレットの完全名。既存 ARN とは同時指定不可。 */
  appSecretName?: string;
  /**
   * /info 認証用と、完全名を指定しない新規 APP_KEY 用シークレットの namespace。
   * 既存 ARN・APP_KEY 完全名と併用できます。
   * @default 'laravel'
   */
  secretNamePrefix?: string;
}

export class LaravelSecretsConstruct extends Construct {
  public readonly appSecret: secretsmanager.ISecret;
  public readonly infoAuthSecret: secretsmanager.Secret;

  constructor(scope: Construct, id: string, props: LaravelSecretsConstructProps = {}) {
    super(scope, id);

    const { existingAppSecretArn, appSecretName, secretNamePrefix = 'laravel' } = props;

    if (existingAppSecretArn !== undefined && appSecretName !== undefined) {
      throw new Error('Specify only one of existingAppSecretArn or appSecretName.');
    }

    const validSecretName = (name: unknown): name is string =>
      typeof name === 'string' && /^[A-Za-z0-9/_+=.@-]{1,512}$/.test(name);
    if (!validSecretName(secretNamePrefix) || !validSecretName(`${secretNamePrefix}/info-auth`)) {
      throw new Error('Secret name prefix must be nonempty and produce a valid /info secret name of at most 512 characters.');
    }
    const infoAuthSecretName = `${secretNamePrefix}/info-auth`;
    if (appSecretName !== undefined && !validSecretName(appSecretName)) {
      throw new Error('App secret name must contain 1–512 characters from letters, digits, /_+=.@-.');
    }

    if (existingAppSecretArn !== undefined) {
      if (typeof existingAppSecretArn !== 'string' ||
          !/^arn:[a-z0-9-]+:secretsmanager:[a-z0-9-]+:\d{12}:secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$/.test(existingAppSecretArn)) {
        throw new Error('existingAppSecretArn must be a complete Secrets Manager ARN, including its six-character suffix.');
      }
      this.appSecret = secretsmanager.Secret.fromSecretCompleteArn(this, 'AppSecret', existingAppSecretArn);
    } else {
      const secretName = appSecretName ?? `${secretNamePrefix}/app-secrets`;
      if (!validSecretName(secretName)) {
        throw new Error('App secret name must contain 1–512 characters from letters, digits, /_+=.@-.');
      }
      if (secretName === infoAuthSecretName) {
        throw new Error('App secret name must differ from the /info authentication secret name.');
      }

      // Laravelアプリケーション用シークレット
      // APP_KEY, DB接続情報などを格納
      this.appSecret = new secretsmanager.Secret(this, 'AppSecret', {
        secretName,
        description: 'Laravel application secrets (APP_KEY, DB credentials, etc.)',
        generateSecretString: {
          secretStringTemplate: JSON.stringify({}),
          generateStringKey: 'APP_KEY',
          passwordLength: 32,
          excludePunctuation: true,
        },
        // デモ用途のため cdk destroy で削除する。
        // （本番運用では RETAIN を検討。RETAIN の場合は APP_KEY を失わない代わりに、
        //  スタック削除後も Secret が残り、同名での作り直し時に衝突しうる。）
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });
    }

    // /info の Basic 認証用シークレット（ユーザー名固定・パスワード自動生成）
    this.infoAuthSecret = new secretsmanager.Secret(this, 'InfoAuthSecret', {
      secretName: infoAuthSecretName,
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
