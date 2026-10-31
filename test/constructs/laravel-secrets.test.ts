import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import * as iam from 'aws-cdk-lib/aws-iam';
import { LaravelSecretsConstruct } from '../../lib/constructs/laravel-secrets';

describe('LaravelSecretsConstruct', () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'TestStack');
    new LaravelSecretsConstruct(stack, 'TestSecrets');
    template = Template.fromStack(stack);
  });

  test('アプリ用と /info 認証用の2つのシークレットが作成される', () => {
    template.resourceCountIs('AWS::SecretsManager::Secret', 2);
  });

  test('シークレットにデフォルトのプレフィックスが設定される', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'laravel/app-secrets',
    });
  });

  test('/info 用 Basic 認証シークレットが生成される', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'laravel/info-auth',
      GenerateSecretString: {
        GenerateStringKey: 'INFO_AUTH_PASSWORD',
      },
    });
  });

  test('APP_KEYが初回デプロイ時に生成される', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      GenerateSecretString: {
        SecretStringTemplate: '{}',
        GenerateStringKey: 'APP_KEY',
        PasswordLength: 32,
        ExcludePunctuation: true,
      },
    });
  });

  test('アプリ用シークレットが cdk destroy で削除される（デモ用途）', () => {
    template.hasResource('AWS::SecretsManager::Secret', {
      Properties: Match.objectLike({ Name: 'laravel/app-secrets' }),
      DeletionPolicy: 'Delete',
      UpdateReplacePolicy: 'Delete',
    });
  });

  describe('カスタムプレフィックス', () => {
    let customTemplate: Template;

    beforeAll(() => {
      const app = new cdk.App();
      const stack = new cdk.Stack(app, 'CustomStack');
      new LaravelSecretsConstruct(stack, 'TestSecrets', {
        secretNamePrefix: 'myapp',
      });
      customTemplate = Template.fromStack(stack);
    });

    test('カスタムプレフィックスでシークレットが作成される', () => {
      customTemplate.hasResourceProperties('AWS::SecretsManager::Secret', {
        Name: 'myapp/app-secrets',
      });
    });
  });

  test('APP_KEY の完全名と /info の namespace を独立して指定できる', () => {
    const stack = new cdk.Stack(new cdk.App(), 'NamedStack');
    new LaravelSecretsConstruct(stack, 'Secrets', {
      appSecretName: 'shared/production/credentials',
      secretNamePrefix: 'laravel/production',
    });

    const named = Template.fromStack(stack);
    named.resourceCountIs('AWS::SecretsManager::Secret', 2);
    named.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'shared/production/credentials' });
    named.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'laravel/production/info-auth' });
  });

  test('既存 APP_KEY を完全 ARN で参照し /info のシークレットは別に作成する', () => {
    const stack = new cdk.Stack(new cdk.App(), 'ImportedStack');
    const arn = 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:shared/app-key-aB3dE6';
    const secrets = new LaravelSecretsConstruct(stack, 'Secrets', {
      existingAppSecretArn: arn,
      secretNamePrefix: 'laravel/staging',
    });
    const role = new iam.Role(stack, 'ExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });
    secrets.appSecret.grantRead(role);
    secrets.infoAuthSecret.grantRead(role);

    const imported = Template.fromStack(stack);
    imported.resourceCountIs('AWS::SecretsManager::Secret', 1);
    imported.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'laravel/staging/info-auth' });
    expect(secrets.appSecret.secretArn).toBe(arn);
    imported.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([Match.objectLike({
          Effect: 'Allow',
          Action: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
          Resource: arn,
        })]),
      },
    });
  });

  test('既存 ARN と APP_KEY の完全名を同時指定すると拒否する', () => {
    const stack = new cdk.Stack(new cdk.App(), 'ConflictStack');
    expect(() => new LaravelSecretsConstruct(stack, 'Secrets', {
      existingAppSecretArn: 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:app-aB3dE6',
      appSecretName: 'production/app',
    })).toThrow(/only one/i);
  });

  test.each([
    { appSecretName: 'laravel/info-auth' },
    { appSecretName: 'laravel/staging/info-auth', secretNamePrefix: 'laravel/staging' },
  ])('新規 APP_KEY と /info 認証用の最終名が衝突すると拒否する: %j', (props) => {
    const stack = new cdk.Stack(new cdk.App(), 'NameCollisionStack');
    expect(() => new LaravelSecretsConstruct(stack, 'Secrets', props)).toThrow(/must differ/i);
  });

  test('別 account・region の既存 ARN は /info と同じ名前でも参照できる', () => {
    const stack = new cdk.Stack(new cdk.App(), 'CrossEnvironmentStack', {
      env: { account: '210987654321', region: 'us-east-1' },
    });
    const arn = 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:laravel/staging/info-auth-aB3dE6';
    const secrets = new LaravelSecretsConstruct(stack, 'Secrets', {
      existingAppSecretArn: arn,
      secretNamePrefix: 'laravel/staging',
    });

    const imported = Template.fromStack(stack);
    imported.resourceCountIs('AWS::SecretsManager::Secret', 1);
    imported.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'laravel/staging/info-auth' });
    expect(secrets.appSecret.secretArn).toBe(arn);
  });

  test.each([
    { existingAppSecretArn: '' },
    { existingAppSecretArn: null as unknown as string },
    { existingAppSecretArn: 'laravel/app-secrets' },
    { existingAppSecretArn: 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:laravel/app-secrets' },
    { existingAppSecretArn: 'arn:aws:ssm:ap-northeast-1:123456789012:parameter:app-aB3dE6' },
    { secretNamePrefix: '' },
    { secretNamePrefix: null as unknown as string },
    { secretNamePrefix: 'contains spaces' },
    { secretNamePrefix: 'x'.repeat(501) },
    { appSecretName: '' },
    { appSecretName: null as unknown as string },
    { appSecretName: 'contains spaces' },
    { appSecretName: 'x'.repeat(513) },
    { existingAppSecretArn: 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:app-aB3dE6', secretNamePrefix: 'x'.repeat(503) },
    { appSecretName: 'production/app', secretNamePrefix: 'contains spaces' },
  ])('不正な入力を拒否する: %j', (props) => {
    const stack = new cdk.Stack(new cdk.App(), 'InvalidStack');
    expect(() => new LaravelSecretsConstruct(stack, 'Secrets', props)).toThrow(/complete.*arn|secret.*name/i);
  });
});
