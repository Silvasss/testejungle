import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SQSClient, GetQueueAttributesCommand } from '@aws-sdk/client-sqs';

@Injectable()
export class SqsClientProvider {
  public readonly client: SQSClient;
  public readonly wagerQueueUrl: string;
  public readonly wagerDlqUrl: string;
  public readonly outboxQueueUrl: string;

  constructor(private readonly configService: ConfigService) {
    const region = this.configService.get<string>('awsRegion', 'us-east-1');
    const endpoint = this.configService.get<string>('sqsEndpoint', 'http://localhost:4566');
    const accessKeyId = this.configService.get<string>('awsAccessKeyId', 'test');
    const secretAccessKey = this.configService.get<string>('awsSecretAccessKey', 'test');

    this.wagerQueueUrl = this.configService.get<string>(
      'sqsWagerQueueUrl',
      'http://localhost:4566/000000000000/wager-transactions.fifo',
    );
    this.wagerDlqUrl = this.configService.get<string>(
      'sqsWagerDlqUrl',
      'http://localhost:4566/000000000000/wager-transactions-dlq.fifo',
    );
    this.outboxQueueUrl = this.configService.get<string>(
      'sqsOutboxQueueUrl',
      'http://localhost:4566/000000000000/integration-events.fifo',
    );

    this.client = new SQSClient({
      region,
      endpoint,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
  }

  async isReachable(): Promise<boolean> {
    try {
      await this.client.send(
        new GetQueueAttributesCommand({
          QueueUrl: this.wagerQueueUrl,
          AttributeNames: ['QueueArn'],
        }),
      );
      return true;
    } catch {
      return false;
    }
  }
}
