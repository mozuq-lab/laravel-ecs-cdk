import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { DatabaseConstruct } from '../../lib/constructs/database';

describe('DatabaseConstruct', () => {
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

  test('MySQL の RDS インスタンスが作成される', () => {
    new DatabaseConstruct(stack, 'Database', { vpc });

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::RDS::DBInstance', {
      Engine: 'mysql',
      DBInstanceClass: 'db.t3.micro',
      MultiAZ: false,
      DBName: 'laravel',
    });
  });

  test('認証情報シークレットが生成される', () => {
    new DatabaseConstruct(stack, 'Database', { vpc });

    const template = Template.fromStack(stack);

    template.resourceCountIs('AWS::SecretsManager::Secret', 1);
  });

  test('allowFrom で 3306 への ingress が追加される', () => {
    const database = new DatabaseConstruct(stack, 'Database', { vpc });
    const peer = new ec2.SecurityGroup(stack, 'Peer', { vpc });
    database.allowFrom(peer);

    const template = Template.fromStack(stack);

    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      FromPort: 3306,
      ToPort: 3306,
      IpProtocol: 'tcp',
    });
  });

  test('プロパティが公開される', () => {
    const database = new DatabaseConstruct(stack, 'Database', { vpc });

    expect(database.endpointAddress).toBeDefined();
    expect(database.secret).toBeDefined();
    expect(database.databaseName).toBe('laravel');
  });
});
