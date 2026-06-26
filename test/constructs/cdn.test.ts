import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { CdnConstruct } from '../../lib/constructs/cdn';

describe('CdnConstruct', () => {
  let stack: cdk.Stack;
  let loadBalancer: elbv2.ApplicationLoadBalancer;

  beforeEach(() => {
    const app = new cdk.App();
    stack = new cdk.Stack(app, 'TestStack');
    const vpc = new ec2.Vpc(stack, 'Vpc');
    loadBalancer = new elbv2.ApplicationLoadBalancer(stack, 'LB', {
      vpc,
      internetFacing: true,
    });
  });

  const create = () =>
    new CdnConstruct(stack, 'Cdn', {
      loadBalancer,
      originVerifyHeaderName: 'X-Origin-Verify',
      originVerifyHeaderValue: 'secret-value',
    });

  test('CloudFront ディストリビューションが作成される', () => {
    create();
    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::CloudFront::Distribution', 1);
  });

  test('オリジンに検証用カスタムヘッダが付与される', () => {
    create();
    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Origins: Match.arrayWith([
          Match.objectLike({
            CustomOriginConfig: Match.objectLike({ OriginProtocolPolicy: 'http-only' }),
            OriginCustomHeaders: Match.arrayWith([
              Match.objectLike({
                HeaderName: 'X-Origin-Verify',
                HeaderValue: 'secret-value',
              }),
            ]),
          }),
        ]),
      }),
    });
  });

  test('視聴者は HTTPS にリダイレクトされる', () => {
    create();
    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          ViewerProtocolPolicy: 'redirect-to-https',
        }),
      }),
    });
  });
});
