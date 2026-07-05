import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as codepipeline from 'aws-cdk-lib/aws-codepipeline';
import * as codepipeline_actions from 'aws-cdk-lib/aws-codepipeline-actions';

export interface PipelineConstructProps {
  repository: ecr.IRepository;
  service: ecs.FargateService;
  sourceObjectKey?: string;

  /**
   * Migrate ステージを配置する VPC（RDS への到達に必要）
   */
  vpc: ec2.IVpc;
  /**
   * マイグレーション対象 DB の接続情報
   */
  database: {
    host: string;
    port: string;
    name: string;
    secret: secretsmanager.ISecret;
  };
  /**
   * デプロイ毎にマイグレーションを実行するかの既定値。
   * CodeBuild の手動起動時に環境変数 RUN_MIGRATIONS を上書きすれば個別制御できる。
   * @default true
   */
  runMigrations?: boolean;
}

export class PipelineConstruct extends Construct {
  public readonly sourceBucket: s3.Bucket;
  public readonly pipeline: codepipeline.Pipeline;
  public readonly migrateProject: codebuild.PipelineProject;

  constructor(scope: Construct, id: string, props: PipelineConstructProps) {
    super(scope, id);

    const {
      repository,
      service,
      sourceObjectKey = 'source.zip',
      vpc,
      database,
      runMigrations = true,
    } = props;

    const account = cdk.Stack.of(this).account;
    const region = cdk.Stack.of(this).region;

    // ソースコード用S3バケット
    this.sourceBucket = new s3.Bucket(this, 'SourceBucket', {
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // CodeBuildプロジェクト（イメージビルド）
    const project = new codebuild.PipelineProject(this, 'BuildProject', {
      environment: {
        buildImage: codebuild.LinuxBuildImage.STANDARD_7_0,
        privileged: true,
        environmentVariables: {
          AWS_ACCOUNT_ID: { value: account },
          AWS_DEFAULT_REGION: { value: region },
          IMAGE_REPO_NAME: { value: repository.repositoryName },
        },
      },
      buildSpec: codebuild.BuildSpec.fromSourceFilename('buildspec.yml'),
    });

    // CodeBuildにECRへのアクセス権限を付与
    repository.grantPullPush(project);

    // マイグレーション用 CodeBuild（VPC 配置・ビルド済みイメージで artisan migrate を実行）
    this.migrateProject = new codebuild.PipelineProject(this, 'MigrateProject', {
      vpc,
      subnetSelection: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      environment: {
        buildImage: codebuild.LinuxBuildImage.STANDARD_7_0,
        privileged: true, // docker pull / run
        environmentVariables: {
          AWS_ACCOUNT_ID: { value: account },
          AWS_DEFAULT_REGION: { value: region },
          RUN_MIGRATIONS: { value: runMigrations ? 'true' : 'false' },
          DB_HOST: { value: database.host },
          DB_PORT: { value: database.port },
          DB_DATABASE: { value: database.name },
          DB_USERNAME: {
            value: `${database.secret.secretArn}:username`,
            type: codebuild.BuildEnvironmentVariableType.SECRETS_MANAGER,
          },
          DB_PASSWORD: {
            value: `${database.secret.secretArn}:password`,
            type: codebuild.BuildEnvironmentVariableType.SECRETS_MANAGER,
          },
        },
      },
      buildSpec: codebuild.BuildSpec.fromObject({
        version: '0.2',
        phases: {
          build: {
            // CodeBuild は commands の各要素を別シェルで実行するため、
            // ガード（RUN_MIGRATIONS スキップ）と本体を 1 コマンドの if/else にまとめる。
            // 別コマンドに分けて `exit 0` でスキップさせると、その 1 行しか終了せず
            // 後続の docker run migrate が実行されてしまう。
            commands: [
              [
                'set -e',
                'if [ "$RUN_MIGRATIONS" != "true" ]; then',
                '  echo "RUN_MIGRATIONS=$RUN_MIGRATIONS - skipping migrations"',
                'else',
                '  echo Logging in to Amazon ECR...',
                '  aws ecr get-login-password --region "$AWS_DEFAULT_REGION" | docker login --username AWS --password-stdin "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_DEFAULT_REGION.amazonaws.com"',
                // Build 成果物の imagedefinitions.json から対象イメージ URI を取得
                '  IMAGE_URI=$(sed -n \'s/.*"imageUri":"\\([^"]*\\)".*/\\1/p\' imagedefinitions.json)',
                '  echo "Running migrations against image: $IMAGE_URI"',
                '  docker pull "$IMAGE_URI"',
                '  docker run --rm -e DB_CONNECTION=mysql -e DB_HOST -e DB_PORT -e DB_DATABASE -e DB_USERNAME -e DB_PASSWORD "$IMAGE_URI" php artisan migrate --force',
                'fi',
              ].join('\n'),
            ],
          },
        },
      }),
    });

    // Migrate プロジェクトにイメージ pull と DB シークレット読み取りを許可
    repository.grantPull(this.migrateProject);
    database.secret.grantRead(this.migrateProject);

    // EcsDeployAction はアプリ用 ECR（this.repository）のイメージを指す新タスク定義を登録する。
    // 初期デプロイの fromAsset はブートストラップの assets リポジトリしか許可しないため、
    // タスク実行ロールにもアプリ用リポジトリの pull 権限を明示的に付与する。
    // obtainExecutionRole() は実行ロールが無ければ生成して返すので、
    // 付与が静かにスキップされる（no-op）ことがなく、必ず権限が付く。
    repository.grantPull(service.taskDefinition.obtainExecutionRole());

    // CodePipeline
    const sourceOutput = new codepipeline.Artifact();
    const buildOutput = new codepipeline.Artifact();

    this.pipeline = new codepipeline.Pipeline(this, 'Pipeline', {
      stages: [
        {
          stageName: 'Source',
          actions: [
            new codepipeline_actions.S3SourceAction({
              actionName: 'S3Source',
              bucket: this.sourceBucket,
              bucketKey: sourceObjectKey,
              output: sourceOutput,
            }),
          ],
        },
        {
          stageName: 'Build',
          actions: [
            new codepipeline_actions.CodeBuildAction({
              actionName: 'CodeBuild',
              project,
              input: sourceOutput,
              outputs: [buildOutput],
            }),
          ],
        },
        {
          stageName: 'Migrate',
          actions: [
            new codepipeline_actions.CodeBuildAction({
              actionName: 'Migrate',
              project: this.migrateProject,
              input: buildOutput,
            }),
          ],
        },
        {
          stageName: 'Deploy',
          actions: [
            new codepipeline_actions.EcsDeployAction({
              actionName: 'ECSDeploy',
              service,
              input: buildOutput,
            }),
          ],
        },
      ],
    });
  }
}
