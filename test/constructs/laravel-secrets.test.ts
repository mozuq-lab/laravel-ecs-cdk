import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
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

  test('シークレットが削除されないポリシーを持つ', () => {
    template.hasResource('AWS::SecretsManager::Secret', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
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
});
