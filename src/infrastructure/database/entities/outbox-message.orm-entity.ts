import { Entity, PrimaryKey, Property } from '@mikro-orm/core';
import { OutboxMessage } from '@domain/entities/outbox-message';

@Entity({ tableName: 'outbox_messages' })
export class OutboxMessageOrmEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ fieldName: 'aggregate_id', type: 'string', length: 128 })
  aggregateId!: string;

  @Property({ fieldName: 'event_type', type: 'string', length: 128 })
  eventType!: string;

  @Property({ type: 'json', columnType: 'jsonb' })
  payload!: Record<string, unknown>;

  @Property({ fieldName: 'occurred_at', type: 'datetime', columnType: 'timestamptz' })
  occurredAt!: Date;

  @Property({ type: 'integer', default: 0 })
  attempts: number = 0;

  @Property({
    fieldName: 'next_attempt_at',
    type: 'datetime',
    columnType: 'timestamptz',
    nullable: true,
  })
  nextAttemptAt?: Date | null;

  @Property({
    fieldName: 'published_at',
    type: 'datetime',
    columnType: 'timestamptz',
    nullable: true,
  })
  publishedAt?: Date | null;

  static fromDomain(msg: OutboxMessage): OutboxMessageOrmEntity {
    const entity = new OutboxMessageOrmEntity();
    entity.id = msg.id;
    entity.aggregateId = msg.aggregateId;
    entity.eventType = msg.eventType;
    entity.payload = { ...msg.payload };
    entity.occurredAt = msg.occurredAt;
    entity.attempts = msg.attempts;
    entity.nextAttemptAt = msg.nextAttemptAt ?? null;
    entity.publishedAt = msg.publishedAt ?? null;
    return entity;
  }

  toDomain(): OutboxMessage {
    return OutboxMessage.rehydrate({
      id: this.id,
      aggregateId: this.aggregateId,
      eventType: this.eventType,
      payload: this.payload,
      occurredAt: new Date(this.occurredAt),
      attempts: this.attempts,
      nextAttemptAt: this.nextAttemptAt ? new Date(this.nextAttemptAt) : undefined,
      publishedAt: this.publishedAt ? new Date(this.publishedAt) : undefined,
    });
  }
}
