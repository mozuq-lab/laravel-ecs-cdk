import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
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
