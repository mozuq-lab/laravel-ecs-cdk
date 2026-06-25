import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elasticache from 'aws-cdk-lib/aws-elasticache';

export interface CacheConstructProps {
  vpc: ec2.IVpc;
  /**
   * ノードタイプ
   * @default 'cache.t4g.micro'
   */
  cacheNodeType?: string;
}

/**
 * ElastiCache for Redis（単一ノード）。
 * セッション/キャッシュ/キューのバックエンドとして利用する。
 */
export class CacheConstruct extends Construct {
  public readonly securityGroup: ec2.SecurityGroup;
  public readonly cluster: elasticache.CfnCacheCluster;
  public readonly endpointAddress: string;
  public readonly endpointPort: string;

  constructor(scope: Construct, id: string, props: CacheConstructProps) {
    super(scope, id);

    const { vpc, cacheNodeType = 'cache.t4g.micro' } = props;

    this.securityGroup = new ec2.SecurityGroup(this, 'SecurityGroup', {
      vpc,
      description: 'Security group for Redis (ElastiCache)',
      allowAllOutbound: true,
    });

    // 分離サブネットに配置
    const subnetGroup = new elasticache.CfnSubnetGroup(this, 'SubnetGroup', {
      description: 'Redis subnet group',
      subnetIds: vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }).subnetIds,
    });

    this.cluster = new elasticache.CfnCacheCluster(this, 'Redis', {
      engine: 'redis',
      cacheNodeType,
      numCacheNodes: 1,
      cacheSubnetGroupName: subnetGroup.ref,
      vpcSecurityGroupIds: [this.securityGroup.securityGroupId],
    });
    this.cluster.addDependency(subnetGroup);

    this.endpointAddress = this.cluster.attrRedisEndpointAddress;
    this.endpointPort = this.cluster.attrRedisEndpointPort;
  }

  /**
   * 指定したリソース（Fargate サービス等）から Redis(6379) への接続を許可する。
   */
  public allowFrom(peer: ec2.IConnectable): void {
    this.securityGroup.connections.allowFrom(peer, ec2.Port.tcp(6379), 'Allow Redis access');
  }
}
