import { InvalidTransactionError } from '../errors/domain.error';

export interface ReceiveInboxProps {
  messageId: string;
  consumerName: string;
  payloadHash: string;
  receivedAt?: Date;
}

export interface InboxMessageState {
  messageId: string;
  consumerName: string;
  payloadHash: string;
  receivedAt: Date;
  processedAt?: Date;
}

export class InboxMessage {
  private constructor(
    public readonly messageId: string,
    public readonly consumerName: string,
    public readonly payloadHash: string,
    public readonly receivedAt: Date,
    private _processedAt?: Date,
  ) {}

  static receive(props: ReceiveInboxProps): InboxMessage {
    const messageId = props.messageId?.trim();
    const consumerName = props.consumerName?.trim();
    const payloadHash = props.payloadHash?.trim();

    if (!messageId || !consumerName || !payloadHash) {
      throw new InvalidTransactionError(
        'InboxMessage requires non-empty messageId, consumerName, and payloadHash',
      );
    }

    return new InboxMessage(
      messageId,
      consumerName,
      payloadHash,
      props.receivedAt ?? new Date(),
      undefined,
    );
  }

  static rehydrate(state: InboxMessageState): InboxMessage {
    return new InboxMessage(
      state.messageId,
      state.consumerName,
      state.payloadHash,
      state.receivedAt,
      state.processedAt,
    );
  }

  get processedAt(): Date | undefined {
    return this._processedAt;
  }

  isProcessed(): boolean {
    return this._processedAt !== undefined;
  }

  markProcessed(at: Date): void {
    this._processedAt = at;
  }
}
