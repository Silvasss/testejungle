import { Migration } from '@mikro-orm/migrations';

export class Migration20261207000000_InitialSchema extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      CREATE TABLE "wallets" (
        "id" UUID NOT NULL,
        "player_id" VARCHAR(128) NOT NULL,
        "currency" CHAR(3) NOT NULL,
        "balance" NUMERIC(20, 2) NOT NULL,
        "version" INTEGER NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL,
        "updated_at" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "wallets_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "uq_wallets_player_currency" UNIQUE ("player_id", "currency"),
        CONSTRAINT "chk_wallets_balance_non_negative" CHECK ("balance" >= 0),
        CONSTRAINT "chk_wallets_version_positive" CHECK ("version" >= 1)
      );
    `);

    this.addSql(`
      CREATE TABLE "wager_transactions" (
        "id" UUID NOT NULL,
        "provider_id" VARCHAR(128) NOT NULL,
        "external_transaction_id" VARCHAR(255) NOT NULL,
        "idempotency_key" VARCHAR(255) NOT NULL,
        "payload_hash" CHAR(64) NOT NULL,
        "wallet_id" UUID NOT NULL,
        "player_id" VARCHAR(128) NOT NULL,
        "round_id" VARCHAR(255) NOT NULL,
        "game_id" VARCHAR(255) NOT NULL,
        "kind" VARCHAR(32) NOT NULL,
        "amount" NUMERIC(20, 2) NOT NULL,
        "currency" CHAR(3) NOT NULL,
        "reference_external_transaction_id" VARCHAR(255) NULL,
        "reference_transaction_id" UUID NULL,
        "status" VARCHAR(32) NOT NULL,
        "failure_code" VARCHAR(64) NULL,
        "retry_count" INTEGER NOT NULL DEFAULT 0,
        "next_retry_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL,
        "processed_at" TIMESTAMPTZ NULL,
        CONSTRAINT "wager_transactions_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "fk_wager_tx_wallet" FOREIGN KEY ("wallet_id") REFERENCES "wallets" ("id") ON DELETE RESTRICT,
        CONSTRAINT "fk_wager_tx_reference" FOREIGN KEY ("reference_transaction_id") REFERENCES "wager_transactions" ("id") ON DELETE RESTRICT,
        CONSTRAINT "uq_wager_tx_idempotency_key" UNIQUE ("idempotency_key"),
        CONSTRAINT "uq_wager_tx_provider_external_id" UNIQUE ("provider_id", "external_transaction_id"),
        CONSTRAINT "chk_wager_tx_amount_non_negative" CHECK ("amount" >= 0)
      );
    `);

    this.addSql(`
      CREATE INDEX "idx_wager_tx_pending_ref"
        ON "wager_transactions" ("next_retry_at", "created_at")
        WHERE "status" = 'PENDING_REFERENCE';
    `);

    this.addSql(`
      CREATE INDEX "idx_wager_tx_wallet_created"
        ON "wager_transactions" ("wallet_id", "created_at");
    `);

    this.addSql(`
      CREATE TABLE "wallet_ledger_entries" (
        "id" UUID NOT NULL,
        "wallet_id" UUID NOT NULL,
        "transaction_id" UUID NOT NULL,
        "direction" VARCHAR(16) NOT NULL,
        "amount" NUMERIC(20, 2) NOT NULL,
        "currency" CHAR(3) NOT NULL,
        "balance_before" NUMERIC(20, 2) NOT NULL,
        "balance_after" NUMERIC(20, 2) NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "wallet_ledger_entries_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "fk_ledger_wallet" FOREIGN KEY ("wallet_id") REFERENCES "wallets" ("id") ON DELETE RESTRICT,
        CONSTRAINT "fk_ledger_transaction" FOREIGN KEY ("transaction_id") REFERENCES "wager_transactions" ("id") ON DELETE RESTRICT,
        CONSTRAINT "uq_ledger_wallet_transaction" UNIQUE ("wallet_id", "transaction_id"),
        CONSTRAINT "chk_ledger_direction" CHECK ("direction" IN ('DEBIT', 'CREDIT')),
        CONSTRAINT "chk_ledger_bal_after_non_neg" CHECK ("balance_after" >= 0)
      );
    `);

    this.addSql(`
      CREATE INDEX "idx_ledger_wallet_cursor"
        ON "wallet_ledger_entries" ("wallet_id", "created_at" ASC, "id" ASC);
    `);

    this.addSql(`
      CREATE TABLE "inbox_messages" (
        "consumer_name" VARCHAR(128) NOT NULL,
        "message_id" VARCHAR(255) NOT NULL,
        "payload_hash" CHAR(64) NOT NULL,
        "received_at" TIMESTAMPTZ NOT NULL,
        "processed_at" TIMESTAMPTZ NULL,
        CONSTRAINT "inbox_messages_pkey" PRIMARY KEY ("consumer_name", "message_id")
      );
    `);

    this.addSql(`
      CREATE TABLE "outbox_messages" (
        "id" UUID NOT NULL,
        "aggregate_id" VARCHAR(128) NOT NULL,
        "event_type" VARCHAR(128) NOT NULL,
        "payload" JSONB NOT NULL,
        "occurred_at" TIMESTAMPTZ NOT NULL,
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "next_attempt_at" TIMESTAMPTZ NULL,
        "published_at" TIMESTAMPTZ NULL,
        CONSTRAINT "outbox_messages_pkey" PRIMARY KEY ("id")
      );
    `);

    this.addSql(`
      CREATE INDEX "idx_outbox_pending_due"
        ON "outbox_messages" ("next_attempt_at", "occurred_at")
        WHERE "published_at" IS NULL;
    `);
  }

  override async down(): Promise<void> {
    this.addSql('DROP TABLE IF EXISTS "outbox_messages" CASCADE;');
    this.addSql('DROP TABLE IF EXISTS "inbox_messages" CASCADE;');
    this.addSql('DROP TABLE IF EXISTS "wallet_ledger_entries" CASCADE;');
    this.addSql('DROP FUNCTION IF EXISTS prevent_wallet_ledger_mutation() CASCADE;');
    this.addSql('DROP TABLE IF EXISTS "wager_transactions" CASCADE;');
    this.addSql('DROP FUNCTION IF EXISTS prevent_terminal_wager_transaction_mutation() CASCADE;');
    this.addSql('DROP TABLE IF EXISTS "wallets" CASCADE;');
  }
}
