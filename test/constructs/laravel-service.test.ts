import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { readFileSync } from 'node:fs';
import { LaravelServiceConstruct } from '../../lib/constructs/laravel-service';

describe('LaravelServiceConstruct', () => {
  let app: cdk.App;
  let stack: cdk.Stack;
  let vpc: ec2.Vpc;

  beforeEach(() => {
    app = new cdk.App();
    stack = new cdk.Stack(app, 'TestStack');
    vpc = new ec2.Vpc(stack, 'Vpc');
  });

  test('初期イメージを Linux AMD64 でビルドする', () => {
    new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    const manifests = app.synth().artifacts
      .filter((artifact) => artifact.manifest.type === 'cdk:asset-manifest')
      .map((artifact) => JSON.parse(readFileSync((artifact as cdk.cx_api.AssetManifestArtifact).file, 'utf8')));
    const images = manifests.flatMap((manifest) => Object.values(manifest.dockerImages ?? {})) as Array<{
      source: { platform?: string };
    }>;

    expect(images).toHaveLength(1);
    expect(images[0].source.platform).toBe('linux/amd64');
  });

  test('タスクを Linux X86_64 で実行する', () => {
    new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    Template.fromStack(stack).hasResourceProperties('AWS::ECS::TaskDefinition', {
      RuntimePlatform: {
        CpuArchitecture: 'X86_64',
        OperatingSystemFamily: 'LINUX',
      },
    });
  });

  test('デフォルト設定でサービスが作成される', () => {
    new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    const template = Template.fromStack(stack);

    template.resourceCountIs('AWS::ECS::Cluster', 1);
    template.resourceCountIs('AWS::ECS::Service', 1);
    template.resourceCountIs('AWS::ECR::Repository', 1);
    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      Cpu: '512',
      Memory: '1024',
    });
  });

  test('カスタムリソース設定が適用される', () => {
    new LaravelServiceConstruct(stack, 'Laravel', {
      vpc,
      cpu: 1024,
      memoryLimitMiB: 2048,
      desiredCount: 2,
    });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      Cpu: '1024',
      Memory: '2048',
    });
    template.hasResourceProperties('AWS::ECS::Service', {
      DesiredCount: 2,
    });
  });

  test('ローリングデプロイ中も既存タスクを維持する', () => {
    new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::ECS::Service', {
      DeploymentConfiguration: {
        MinimumHealthyPercent: 100,
        DeploymentCircuitBreaker: {
          Enable: true,
          Rollback: true,
        },
      },
    });
  });

  test('コンテナ名がwebに設定される', () => {
    new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      ContainerDefinitions: [
        {
          Name: 'web',
          PortMappings: [
            {
              ContainerPort: 80,
              Protocol: 'tcp',
            },
          ],
        },
      ],
    });
  });

  test('ALBが作成される', () => {
    new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    const template = Template.fromStack(stack);

    template.resourceCountIs('AWS::ElasticLoadBalancingV2::LoadBalancer', 1);
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', {
      Scheme: 'internet-facing',
      Type: 'application',
    });
  });

  test('プロパティが公開される', () => {
    const service = new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    expect(service.repository).toBeDefined();
    expect(service.cluster).toBeDefined();
    expect(service.service).toBeDefined();
    expect(service.loadBalancer).toBeDefined();
    expect(service.listener).toBeDefined();
  });

  test('ECR でイメージスキャンとライフサイクルが有効', () => {
    new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::ECR::Repository', {
      ImageScanningConfiguration: { ScanOnPush: true },
      LifecyclePolicy: Match.objectLike({
        LifecyclePolicyText: Match.anyValue(),
      }),
    });
  });

  test('ヘルスチェックパスが /up に設定される', () => {
    new LaravelServiceConstruct(stack, 'Laravel', { vpc });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      HealthCheckPath: '/up',
    });
  });

  test('オリジン検証: ヘッダ一致のみ転送し、それ以外は 403', () => {
    new LaravelServiceConstruct(stack, 'Laravel', {
      vpc,
      originVerifyHeaderName: 'X-Origin-Verify',
      originVerifyHeaderValue: 'abc123',
    });

    const template = Template.fromStack(stack);

    // ヘッダ一致のリスナールール
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
      Conditions: Match.arrayWith([
        Match.objectLike({
          Field: 'http-header',
          HttpHeaderConfig: Match.objectLike({
            HttpHeaderName: 'X-Origin-Verify',
            Values: ['abc123'],
          }),
        }),
      ]),
    });

    // デフォルトは 403
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      DefaultActions: Match.arrayWith([
        Match.objectLike({
          Type: 'fixed-response',
          FixedResponseConfig: Match.objectLike({ StatusCode: '403' }),
        }),
      ]),
    });
  });
});
