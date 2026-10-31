import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaravelEcsCdkStack } from '../lib/laravel-ecs-cdk-stack';

describe('LaravelEcsCdkStack', () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new LaravelEcsCdkStack(app, 'TestStack');
    template = Template.fromStack(stack);
  });

  describe('Network', () => {
    test('VPCが作成される', () => {
      template.resourceCountIs('AWS::EC2::VPC', 1);
    });

    test('NATゲートウェイが1つ作成される', () => {
      template.resourceCountIs('AWS::EC2::NatGateway', 1);
    });
  });

  describe('ECS', () => {
    test('ECSクラスターが作成される', () => {
      template.resourceCountIs('AWS::ECS::Cluster', 1);
    });

    test('Fargateサービスが作成される', () => {
      template.resourceCountIs('AWS::ECS::Service', 1);
    });

    test('タスク定義が正しいリソース設定を持つ', () => {
      template.hasResourceProperties('AWS::ECS::TaskDefinition', {
        Cpu: '512',
        Memory: '1024',
      });
    });
  });

  describe('ECR', () => {
    test('ECRリポジトリが作成される', () => {
      template.resourceCountIs('AWS::ECR::Repository', 1);
    });
  });

  describe('Database (RDS)', () => {
    test('MySQL の RDS インスタンスが作成される', () => {
      template.hasResourceProperties('AWS::RDS::DBInstance', {
        Engine: 'mysql',
        DBInstanceClass: 'db.t3.micro',
      });
    });
  });

  describe('Cache (Redis)', () => {
    test('Redis クラスターが作成される', () => {
      template.resourceCountIs('AWS::ElastiCache::CacheCluster', 1);
    });
  });

  describe('CloudFront', () => {
    test('ディストリビューションが作成される', () => {
      template.resourceCountIs('AWS::CloudFront::Distribution', 1);
    });

    test('CloudFront ドメインが出力される', () => {
      const outputs = template.findOutputs('DistributionDomainName');
      expect(Object.keys(outputs).length).toBe(1);
    });
  });

  describe('Load Balancer', () => {
    test('ALBが作成される', () => {
      template.resourceCountIs('AWS::ElasticLoadBalancingV2::LoadBalancer', 1);
    });

    test('ターゲットグループが作成される', () => {
      template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
        HealthCheckPath: '/up',
        Port: 80,
        Protocol: 'HTTP',
      });
    });
  });

  describe('Secrets', () => {
    const existingAppSecretArn = 'arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:shared/laravel-key-aB3dE6';

    test('既定 APP_KEY の論理 ID・名前・生成設定・削除方針を維持する', () => {
      const appSecrets = template.findResources('AWS::SecretsManager::Secret', {
        Properties: { GenerateSecretString: { GenerateStringKey: 'APP_KEY' } },
      });
      expect(Object.keys(appSecrets)).toEqual(['SecretsAppSecretDB1DBDCA']);
      expect(appSecrets.SecretsAppSecretDB1DBDCA).toMatchObject({
        Properties: {
          Name: 'laravel/app-secrets',
          GenerateSecretString: {
            SecretStringTemplate: '{}',
            GenerateStringKey: 'APP_KEY',
            PasswordLength: 32,
            ExcludePunctuation: true,
          },
        },
        DeletionPolicy: 'Delete',
        UpdateReplacePolicy: 'Delete',
      });
    });

    test('namespace を変更すると APP_KEY と /info の両方に反映する', () => {
      const stack = new LaravelEcsCdkStack(new cdk.App(), 'StagingStack', { secretNamePrefix: 'laravel/staging' });
      const staging = Template.fromStack(stack);
      staging.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'laravel/staging/app-secrets' });
      staging.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'laravel/staging/info-auth' });
    });

    test('APP_KEY の完全名と /info の namespace を Stack から指定できる', () => {
      const stack = new LaravelEcsCdkStack(new cdk.App(), 'NamedStack', {
        appSecretName: 'shared/production-key',
        secretNamePrefix: 'laravel/production',
      });
      const named = Template.fromStack(stack);
      named.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'shared/production-key' });
      named.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'laravel/production/info-auth' });
    });

    test('既存 APP_KEY と別 namespace の /info 資格情報を ECS に注入し実行ロールから読める', () => {
      const stack = new LaravelEcsCdkStack(new cdk.App(), 'ImportedStack', {
        existingAppSecretArn,
        secretNamePrefix: 'laravel/staging',
      });
      const imported = Template.fromStack(stack);
      imported.resourceCountIs('AWS::SecretsManager::Secret', Object.keys(template.findResources('AWS::SecretsManager::Secret')).length - 1);
      imported.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'laravel/staging/info-auth' });
      expect(imported.findResources('AWS::SecretsManager::Secret', {
        Properties: { GenerateSecretString: { GenerateStringKey: 'APP_KEY' } },
      })).toEqual({});
      imported.hasResourceProperties('AWS::ECS::TaskDefinition', {
        ContainerDefinitions: Match.arrayWith([Match.objectLike({
          Name: 'web',
          Secrets: Match.arrayWith([
            { Name: 'APP_KEY', ValueFrom: `${existingAppSecretArn}:APP_KEY::` },
            { Name: 'INFO_AUTH_USER', ValueFrom: { 'Fn::Join': ['', [{ Ref: 'SecretsInfoAuthSecretF3B38ABC' }, ':INFO_AUTH_USER::']] } },
            { Name: 'INFO_AUTH_PASSWORD', ValueFrom: { 'Fn::Join': ['', [{ Ref: 'SecretsInfoAuthSecretF3B38ABC' }, ':INFO_AUTH_PASSWORD::']] } },
          ]),
        })]),
      });
      const task = Object.values(imported.findResources('AWS::ECS::TaskDefinition'))[0];
      const executionRole = task.Properties.ExecutionRoleArn['Fn::GetAtt'][0];
      for (const resource of [existingAppSecretArn, { Ref: 'SecretsInfoAuthSecretF3B38ABC' }]) {
        imported.hasResourceProperties('AWS::IAM::Policy', {
          Roles: [{ Ref: executionRole }],
          PolicyDocument: {
            Statement: Match.arrayWith([Match.objectLike({
              Effect: 'Allow',
              Action: Match.arrayWith(['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret']),
              Resource: resource,
            })]),
          },
        });
      }
      imported.hasOutput('AppSecretArn', { Value: existingAppSecretArn });
    });

    test.each([
      { context: { existingAppSecretArn, secretNamePrefix: 'laravel/staging' }, appSecretName: undefined, infoAuthName: 'laravel/staging/info-auth' },
      { context: { secretNamePrefix: 'laravel/staging' }, appSecretName: 'laravel/staging/app-secrets', infoAuthName: 'laravel/staging/info-auth' },
      { context: { appSecretName: 'shared/production-key', secretNamePrefix: 'laravel/production' }, appSecretName: 'shared/production-key', infoAuthName: 'laravel/production/info-auth' },
    ])('CDK エントリーポイントから context を合成へ反映する: %j', ({ context, appSecretName, infoAuthName }) => {
      const outdir = mkdtempSync(join(tmpdir(), 'laravel-cdk-context-'));
      try {
        const result = spawnSync(process.execPath, [
          require.resolve('ts-node/dist/bin'), '--prefer-ts-exts', 'bin/laravel-ecs-cdk.ts',
        ], {
          cwd: join(__dirname, '..'),
          env: { ...process.env, CDK_CONTEXT_JSON: JSON.stringify(context), CDK_OUTDIR: outdir },
          encoding: 'utf8',
          timeout: 30000,
        });
        expect({ status: result.status, error: result.error }).toEqual({ status: 0, error: undefined });
        const synthesized = Template.fromJSON(JSON.parse(readFileSync(join(outdir, 'LaravelEcsCdkStack.template.json'), 'utf8')));
        synthesized.hasResourceProperties('AWS::SecretsManager::Secret', { Name: infoAuthName });
        if (appSecretName) {
          synthesized.hasResourceProperties('AWS::SecretsManager::Secret', { Name: appSecretName });
        } else {
          synthesized.resourceCountIs('AWS::SecretsManager::Secret', Object.keys(template.findResources('AWS::SecretsManager::Secret')).length - 1);
          synthesized.hasOutput('AppSecretArn', { Value: existingAppSecretArn });
        }
      } finally {
        rmSync(outdir, { recursive: true, force: true });
      }
    });

    test.each(['existingAppSecretArn', 'appSecretName', 'secretNamePrefix'])('context の明示的 null を拒否する: %s', (key) => {
      const outdir = mkdtempSync(join(tmpdir(), 'laravel-cdk-invalid-context-'));
      try {
        const result = spawnSync(process.execPath, [
          require.resolve('ts-node/dist/bin'), '--prefer-ts-exts', 'bin/laravel-ecs-cdk.ts',
        ], {
          cwd: join(__dirname, '..'),
          env: { ...process.env, CDK_CONTEXT_JSON: JSON.stringify({ [key]: null }), CDK_OUTDIR: outdir },
          encoding: 'utf8',
          timeout: 30000,
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toMatch(/complete.*arn|secret.*name/i);
      } finally {
        rmSync(outdir, { recursive: true, force: true });
      }
    });

    test('アプリケーション用シークレットが作成される', () => {
      template.hasResourceProperties('AWS::SecretsManager::Secret', {
        Name: 'laravel/app-secrets',
      });
    });

    test('シークレットARNが出力される', () => {
      const outputs = template.findOutputs('AppSecretArn');
      expect(Object.keys(outputs).length).toBe(1);
    });

    test('APP_KEYが空文字ではなく生成される', () => {
      template.hasResourceProperties('AWS::SecretsManager::Secret', {
        GenerateSecretString: {
          SecretStringTemplate: '{}',
          GenerateStringKey: 'APP_KEY',
          PasswordLength: 32,
          ExcludePunctuation: true,
        },
      });
    });
  });

  describe('Environment Variables', () => {
    // webコンテナを持つタスク定義を取得するヘルパー
    const getWebContainerDef = () => {
      const resources = template.findResources('AWS::ECS::TaskDefinition');
      for (const taskDef of Object.values(resources)) {
        const containers = taskDef.Properties?.ContainerDefinitions || [];
        const webContainer = containers.find((c: { Name: string }) => c.Name === 'web');
        if (webContainer) return webContainer;
      }
      return null;
    };

    test('タスク定義に本番環境用の環境変数が設定される', () => {
      const containerDef = getWebContainerDef();
      expect(containerDef).not.toBeNull();

      // 主要な環境変数が設定されていることを確認
      const envVars = containerDef.Environment as Array<{ Name: string; Value: string }>;
      const envMap = Object.fromEntries(envVars.map((e) => [e.Name, e.Value]));

      expect(envMap.APP_ENV).toBe('production');
      expect(envMap.APP_DEBUG).toBe('false');
      expect(envMap.LOG_CHANNEL).toBe('stderr');
      expect(envMap.DB_CONNECTION).toBe('mysql');
      expect(envMap.SESSION_DRIVER).toBe('redis');
      expect(envMap.CACHE_STORE).toBe('redis');
    });

    test('タスク定義にシークレットが設定される', () => {
      const containerDef = getWebContainerDef();
      expect(containerDef).not.toBeNull();

      // APP_KEYシークレットが設定されていることを確認
      const secrets = containerDef.Secrets as Array<{ Name: string }>;
      const secretNames = secrets.map((s) => s.Name);
      expect(secretNames).toContain('APP_KEY');
    });
  });

  describe('CI/CD Pipeline', () => {
    test('S3ソースバケットが作成される', () => {
      template.hasResourceProperties('AWS::S3::Bucket', {
        VersioningConfiguration: {
          Status: 'Enabled',
        },
      });
    });

    test('CodeBuildプロジェクトが作成される', () => {
      template.hasResourceProperties('AWS::CodeBuild::Project', {
        Environment: {
          ComputeType: 'BUILD_GENERAL1_SMALL',
          Image: 'aws/codebuild/standard:7.0',
          PrivilegedMode: true,
        },
      });
    });

    test('CodePipelineがSource/Build/Migrate/Deployの4ステージを持つ', () => {
      template.hasResourceProperties('AWS::CodePipeline::Pipeline', {
        Stages: [
          { Name: 'Source' },
          { Name: 'Build' },
          { Name: 'Migrate' },
          { Name: 'Deploy' },
        ],
      });
    });
  });

  describe('Outputs', () => {
    test('S3バケット名が出力される', () => {
      const outputs = template.findOutputs('SourceBucketName');
      expect(Object.keys(outputs).length).toBe(1);
    });
  });
});

describe('LaravelEcsCdkStack (runMigrations=false)', () => {
  test('cdk.json 相当の boolean false でマイグレーションが無効化される', () => {
    // -c runMigrations=false（文字列）だけでなく、cdk.json の "runMigrations": false
    // （boolean）でも無効化できることを検証する（String() 正規化の回帰防止）。
    const app = new cdk.App({ context: { runMigrations: false } });
    const stack = new LaravelEcsCdkStack(app, 'TestStackNoMigrations');
    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::CodeBuild::Project', {
      Environment: Match.objectLike({
        EnvironmentVariables: Match.arrayWith([
          Match.objectLike({ Name: 'RUN_MIGRATIONS', Value: 'false' }),
        ]),
      }),
    });
  });
});
