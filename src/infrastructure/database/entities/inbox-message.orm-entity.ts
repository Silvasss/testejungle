import { Entity, PrimaryKey, PrimaryKeyProp, Property } from '@mikro-orm/core';
import { InboxMessage } from '@domain/entities/inbox-message';

@Entity({ tableName: 'inbox_messages' })
export class InboxMessageOrmEntity {
  [PrimaryKeyProp]?: ['consumerName', 'messageId'];

  @PrimaryKey({ fieldName: 'consumer_name', type: 'string', length: 128 })
  consumerName!: string;

  @PrimaryKey({ fieldName: 'message_id', type: 'string', length: 255 })
  messageId!: string;

  @Property({ fieldName: 'payload_hash', type: 'string', columnType: 'char(64)' })
  payloadHash!: string;

  @Property({ fieldName: 'received_at', type: 'datetime', columnType: 'timestamptz' })
  receivedAt!: Date;

  @Property({
    fieldName: 'processed_at',
    type: 'datetime',
    columnType: 'timestamptz',
    nullable: true,
  })
  processedAt?: Date | null;

  static fromDomain(msg: InboxMessage): InboxMessageOrmEntity {
    const entity = new InboxMessageOrmEntity();
    entity.consumerName = msg.consumerName;
    entity.messageId = msg.messageId;
    entity.payloadHash = msg.payloadHash;
    entity.receivedAt = msg.receivedAt;
    entity.processedAt = msg.processedAt ?? null;
    return entity;
  }

  toDomain(): InboxMessage {
    return InboxMessage.rehydrate({
      consumerName: this.consumerName,
      messageId: this.messageId,
      payloadHash: this.payloadHash,
      receivedAt: new Date(this.receivedAt),
      processedAt: this.processedAt ? new Date(this.processedAt) : undefined,
    });
  }
}
