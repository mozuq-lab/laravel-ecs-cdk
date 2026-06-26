import { Construct } from 'constructs';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';

export interface CdnConstructProps {
  /**
   * オリジンとなる ALB（インターネット向け）
   */
  loadBalancer: elbv2.IApplicationLoadBalancer;
  /**
   * オリジン保護用カスタムヘッダ名
   */
  originVerifyHeaderName: string;
  /**
   * オリジン保護用カスタムヘッダ値（ALB リスナールールと一致させる）
   */
  originVerifyHeaderValue: string;
}

// 静的アセットはキャッシュ対象とするパスパターン
const STATIC_ASSET_PATTERNS = ['*.css', '*.js', '*.svg', '*.png', '*.jpg', '*.ico', '*.woff2'];

/**
 * ALB の前段に配置する CloudFront ディストリビューション。
 * - 視聴者は HTTPS（HTTP はリダイレクト）
 * - 動的コンテンツはキャッシュせず Cookie/CSRF を透過
 * - オリジンへはシークレットカスタムヘッダを付与（直接アクセスを防止）
 */
export class CdnConstruct extends Construct {
  public readonly distribution: cloudfront.Distribution;

  constructor(scope: Construct, id: string, props: CdnConstructProps) {
    super(scope, id);

    const { loadBalancer, originVerifyHeaderName, originVerifyHeaderValue } = props;

    const origin = new origins.LoadBalancerV2Origin(loadBalancer, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
      httpPort: 80,
      customHeaders: {
        [originVerifyHeaderName]: originVerifyHeaderValue,
      },
    });

    // 静的アセット用（キャッシュ有効・Cookie 不要）
    const staticBehavior: cloudfront.BehaviorOptions = {
      origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
    };

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: 'Laravel app (ALB origin)',
      // 動的コンテンツ: キャッシュ無効・全ヘッダ/Cookie/クエリを透過
      defaultBehavior: {
        origin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
      },
      additionalBehaviors: Object.fromEntries(
        STATIC_ASSET_PATTERNS.map((pattern) => [pattern, staticBehavior]),
      ),
    });
  }
}
