import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { CacheConstruct } from '../../lib/constructs/cache';

describe('CacheConstruct', () => {
  let stack: cdk.Stack;
  let vpc: ec2.Vpc;

  beforeEach(() => {
    const app = new cdk.App();
    stack = new cdk.Stack(app, 'TestStack');
    vpc = new ec2.Vpc(stack, 'Vpc', {
      subnetConfiguration: [
        { name: 'pub', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'iso', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
  });

  test('Redis クラスターが作成される', () => {
    new CacheConstruct(stack, 'Cache', { vpc });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::ElastiCache::CacheCluster', {
      Engine: 'redis',
      CacheNodeType: 'cache.t4g.micro',
      NumCacheNodes: 1,
    });
  });

  test('サブネットグループが作成される', () => {
    new CacheConstruct(stack, 'Cache', { vpc });

    const template = Template.fromStack(stack);

    template.resourceCountIs('AWS::ElastiCache::SubnetGroup', 1);
  });

  test('allowFrom で 6379 への ingress が追加される', () => {
    const cache = new CacheConstruct(stack, 'Cache', { vpc });
    const peer = new ec2.SecurityGroup(stack, 'Peer', { vpc });
    cache.allowFrom(peer);

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      FromPort: 6379,
      ToPort: 6379,
      IpProtocol: 'tcp',
    });
  });

  test('プロパティが公開される', () => {
    const cache = new CacheConstruct(stack, 'Cache', { vpc });

    expect(cache.endpointAddress).toBeDefined();
    expect(cache.securityGroup).toBeDefined();
  });
});
