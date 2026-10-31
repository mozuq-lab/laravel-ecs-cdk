import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecs_patterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecr_assets from 'aws-cdk-lib/aws-ecr-assets';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as path from 'path';

export interface LaravelServiceConstructProps {
  vpc: ec2.IVpc;
  cpu?: number;
  memoryLimitMiB?: number;
  desiredCount?: number;
  /**
   * 環境変数 (非機密情報)
   */
  environment?: { [key: string]: string };
  /**
   * シークレット (機密情報)
   */
  secrets?: { [key: string]: ecs.Secret };
  /**
   * オリジン保護用のカスタムヘッダ名。指定時、ALB はこのヘッダが一致する
   * リクエストのみ転送し、それ以外は 403 を返す（CloudFront 経由のみ許可）。
   */
  originVerifyHeaderName?: string;
  /**
   * オリジン保護用のカスタムヘッダ値（CloudFront が付与する値と一致させる）。
   */
  originVerifyHeaderValue?: string;
}

export class LaravelServiceConstruct extends Construct {
  public readonly repository: ecr.Repository;
  public readonly cluster: ecs.Cluster;
  public readonly service: ecs.FargateService;
  public readonly loadBalancer: elbv2.IApplicationLoadBalancer;
  public readonly listener: elbv2.ApplicationListener;

  constructor(scope: Construct, id: string, props: LaravelServiceConstructProps) {
    super(scope, id);

    const {
      vpc,
      cpu = 512,
      memoryLimitMiB = 1024,
      desiredCount = 1,
      environment = {},
      secrets = {},
      originVerifyHeaderName,
      originVerifyHeaderValue,
    } = props;

    // ECRリポジトリ
    this.repository = new ecr.Repository(this, 'Repository', {
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      emptyOnDelete: true,
      imageScanOnPush: true, // push 時に脆弱性スキャン
      lifecycleRules: [{ maxImageCount: 10 }], // 古いイメージを自動削除
    });

    // ECSクラスター
    this.cluster = new ecs.Cluster(this, 'Cluster', {
      vpc,
    });

    // Fargateサービス
    // 初期デプロイメントには fromAsset を使用し、
    // 以降はCodePipelineがECRからの新しいイメージでサービスを更新
    const loadBalancedFargateService = new ecs_patterns.ApplicationLoadBalancedFargateService(this, 'Service', {
      cluster: this.cluster,
      cpu,
      desiredCount,
      minHealthyPercent: 100,
      circuitBreaker: { rollback: true },
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.X86_64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
      taskImageOptions: {
        // Fargate の既定は linux/amd64。ビルドマシンが arm64（Apple Silicon 等）でも
        // amd64 イメージを生成し、実行環境とのアーキテクチャ不一致を防ぐ。
        image: ecs.ContainerImage.fromAsset(path.join(__dirname, '../../laravel'), {
          platform: ecr_assets.Platform.LINUX_AMD64,
        }),
        containerPort: 80,
        containerName: 'web', // imagedefinitions.jsonにとって重要
        environment,
        secrets,
      },
      memoryLimitMiB,
      publicLoadBalancer: true,
    });

    // ヘルスチェック（Laravel 標準のヘルスエンドポイント /up を使用）
    loadBalancedFargateService.targetGroup.configureHealthCheck({
      path: '/up',
    });

    this.service = loadBalancedFargateService.service;
    this.loadBalancer = loadBalancedFargateService.loadBalancer;
    this.listener = loadBalancedFargateService.listener;

    // オリジン保護: CloudFront が付与するカスタムヘッダが一致する場合のみ転送し、
    // それ以外（ALB への直接アクセス）は 403 を返す
    if (originVerifyHeaderName && originVerifyHeaderValue) {
      this.listener.addAction('OriginVerifyForward', {
        priority: 1,
        conditions: [
          elbv2.ListenerCondition.httpHeader(originVerifyHeaderName, [originVerifyHeaderValue]),
        ],
        action: elbv2.ListenerAction.forward([loadBalancedFargateService.targetGroup]),
      });

      // デフォルトアクションを 403 に変更（ヘッダ不一致＝直接アクセスを拒否）
      const cfnListener = this.listener.node.defaultChild as elbv2.CfnListener;
      cfnListener.defaultActions = [
        {
          type: 'fixed-response',
          fixedResponseConfig: {
            statusCode: '403',
            contentType: 'text/plain',
            messageBody: 'Forbidden',
          },
        },
      ];
    }
  }
}
