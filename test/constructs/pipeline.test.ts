import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { PipelineConstruct } from '../../lib/constructs/pipeline';

describe('PipelineConstruct', () => {
  let stack: cdk.Stack;
  let vpc: ec2.Vpc;
  let repository: ecr.Repository;
  let service: ecs.FargateService;
  let database: { host: string; port: string; name: string; secret: secretsmanager.ISecret };

  beforeEach(() => {
    const app = new cdk.App();
    stack = new cdk.Stack(app, 'TestStack', {
      env: { account: '123456789012', region: 'ap-northeast-1' },
    });

    vpc = new ec2.Vpc(stack, 'Vpc');
    repository = new ecr.Repository(stack, 'Repository');

    const cluster = new ecs.Cluster(stack, 'Cluster', { vpc });
    const taskDefinition = new ecs.FargateTaskDefinition(stack, 'TaskDef');
    taskDefinition.addContainer('web', {
      image: ecs.ContainerImage.fromRegistry('amazon/amazon-ecs-sample'),
      memoryLimitMiB: 512,
    });

    service = new ecs.FargateService(stack, 'Service', {
      cluster,
      taskDefinition,
    });

    database = {
      host: 'db.example.com',
      port: '3306',
      name: 'laravel',
      secret: new secretsmanager.Secret(stack, 'DbSecret'),
    };
  });

  test('S3ソースバケットが作成される', () => {
    new PipelineConstruct(stack, 'Pipeline', { repository, service, vpc, database });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: {
        Status: 'Enabled',
      },
    });
  });

  test('CodeBuildプロジェクトが作成される', () => {
    new PipelineConstruct(stack, 'Pipeline', { repository, service, vpc, database });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::CodeBuild::Project', {
      Environment: {
        ComputeType: 'BUILD_GENERAL1_SMALL',
        Image: 'aws/codebuild/standard:7.0',
        PrivilegedMode: true,
        EnvironmentVariables: Match.arrayWith([
          Match.objectLike({ Name: 'AWS_ACCOUNT_ID' }),
          Match.objectLike({ Name: 'AWS_DEFAULT_REGION' }),
          Match.objectLike({ Name: 'IMAGE_REPO_NAME' }),
        ]),
      },
    });
  });

  test('CodePipelineがSource/Build/Migrate/Deployの4ステージで作成される', () => {
    new PipelineConstruct(stack, 'Pipeline', { repository, service, vpc, database });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::CodePipeline::Pipeline', {
      Stages: [
        { Name: 'Source' },
        { Name: 'Build' },
        { Name: 'Migrate' },
        { Name: 'Deploy' },
      ],
    });
  });

  test('カスタムソースオブジェクトキーが設定される', () => {
    new PipelineConstruct(stack, 'Pipeline', {
      repository,
      service,
      vpc,
      database,
      sourceObjectKey: 'custom-source.zip',
    });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::CodePipeline::Pipeline', {
      Stages: Match.arrayWith([
        Match.objectLike({
          Name: 'Source',
          Actions: Match.arrayWith([
            Match.objectLike({
              Configuration: Match.objectLike({
                S3ObjectKey: 'custom-source.zip',
              }),
            }),
          ]),
        }),
      ]),
    });
  });

  test('プロパティが公開される', () => {
    const pipeline = new PipelineConstruct(stack, 'Pipeline', { repository, service, vpc, database });

    expect(pipeline.sourceBucket).toBeDefined();
    expect(pipeline.pipeline).toBeDefined();
  });

  test('Migrate プロジェクトが VPC 内で RUN_MIGRATIONS=true で作成される', () => {
    new PipelineConstruct(stack, 'Pipeline', { repository, service, vpc, database });

    const template = Template.fromStack(stack);

    // Build と Migrate の2プロジェクト
    template.resourceCountIs('AWS::CodeBuild::Project', 2);

    template.hasResourceProperties('AWS::CodeBuild::Project', {
      VpcConfig: Match.anyValue(),
      Environment: Match.objectLike({
        EnvironmentVariables: Match.arrayWith([
          Match.objectLike({ Name: 'RUN_MIGRATIONS', Value: 'true' }),
        ]),
      }),
    });
  });

  test('runMigrations=false で RUN_MIGRATIONS=false になる', () => {
    new PipelineConstruct(stack, 'Pipeline', {
      repository,
      service,
      vpc,
      database,
      runMigrations: false,
    });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::CodeBuild::Project', {
      Environment: Match.objectLike({
        EnvironmentVariables: Match.arrayWith([
          Match.objectLike({ Name: 'RUN_MIGRATIONS', Value: 'false' }),
        ]),
      }),
    });
  });

  test('Migrate プロジェクトが公開される', () => {
    const pipeline = new PipelineConstruct(stack, 'Pipeline', { repository, service, vpc, database });

    expect(pipeline.migrateProject).toBeDefined();
  });

  test('CodeBuildにECRへのアクセス権限が付与される', () => {
    new PipelineConstruct(stack, 'Pipeline', { repository, service, vpc, database });

    const template = Template.fromStack(stack);

    // CodeBuildのIAMポリシーにECR関連の権限が含まれていることを確認
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith([
              'ecr:BatchCheckLayerAvailability',
              'ecr:GetDownloadUrlForLayer',
              'ecr:BatchGetImage',
            ]),
          }),
        ]),
      },
    });
  });

  test('タスク実行ロールにアプリ用 ECR リポジトリの pull 権限が付与される', () => {
    new PipelineConstruct(stack, 'Pipeline', { repository, service, vpc, database });

    // obtainExecutionRole() により実行ロールが生成される（未生成なら undefined のまま）
    const executionRole = service.taskDefinition.executionRole;
    expect(executionRole).toBeDefined();

    const template = Template.fromStack(stack);
    const roleLogicalId = stack.getLogicalId(
      executionRole!.node.defaultChild as cdk.CfnElement,
    );

    // 実行ロール自身にアタッチされたポリシーが、アプリ用 ECR の pull 権限を含む
    template.hasResourceProperties('AWS::IAM::Policy', {
      Roles: Match.arrayWith([{ Ref: roleLogicalId }]),
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith([
              'ecr:BatchCheckLayerAvailability',
              'ecr:GetDownloadUrlForLayer',
              'ecr:BatchGetImage',
            ]),
          }),
        ]),
      },
    });
  });
});
