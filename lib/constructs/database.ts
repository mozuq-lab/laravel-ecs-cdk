import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';

export interface DatabaseConstructProps {
  vpc: ec2.IVpc;
  /**
   * データベース名
   * @default 'laravel'
   */
  databaseName?: string;
  /**
   * インスタンスタイプ
   * @default db.t3.micro
   */
  instanceType?: ec2.InstanceType;
}

/**
 * RDS MySQL（単一AZ）。デモ向けの低コスト構成。
 * 認証情報は Secrets Manager に自動生成される。
 */
export class DatabaseConstruct extends Construct {
  public readonly instance: rds.DatabaseInstance;
  public readonly securityGroup: ec2.SecurityGroup;
  public readonly secret: secretsmanager.ISecret;
  public readonly endpointAddress: string;
  public readonly port: string;
  public readonly databaseName: string;

  constructor(scope: Construct, id: string, props: DatabaseConstructProps) {
    super(scope, id);

    const {
      vpc,
      databaseName = 'laravel',
      instanceType = ec2.InstanceType.of(ec2.InstanceClass.BURSTABLE3, ec2.InstanceSize.MICRO),
    } = props;

    this.databaseName = databaseName;

    this.securityGroup = new ec2.SecurityGroup(this, 'SecurityGroup', {
      vpc,
      description: 'Security group for RDS MySQL',
      allowAllOutbound: true,
    });

    this.instance = new rds.DatabaseInstance(this, 'Instance', {
      engine: rds.DatabaseInstanceEngine.mysql({
        version: rds.MysqlEngineVersion.VER_8_0,
      }),
      instanceType,
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [this.securityGroup],
      credentials: rds.Credentials.fromGeneratedSecret('admin'),
      databaseName,
      allocatedStorage: 20,
      storageType: rds.StorageType.GP3,
      multiAz: false,
      // デモ用のコスト最適化（バックアップ無効・削除時に残さない）
      backupRetention: cdk.Duration.days(0),
      deleteAutomatedBackups: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // fromGeneratedSecret 指定時は secret が必ず生成される
    this.secret = this.instance.secret!;
    this.endpointAddress = this.instance.dbInstanceEndpointAddress;
    this.port = this.instance.dbInstanceEndpointPort;
  }

  /**
   * 指定したリソース（Fargate サービスや CodeBuild 等）から MySQL(3306) への接続を許可する。
   */
  public allowFrom(peer: ec2.IConnectable, description = 'Allow MySQL access'): void {
    this.securityGroup.connections.allowFrom(peer, ec2.Port.tcp(3306), description);
  }
}
