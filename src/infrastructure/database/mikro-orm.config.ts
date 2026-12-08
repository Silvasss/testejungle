import { defineConfig } from '@mikro-orm/postgresql';
import { Migrator } from '@mikro-orm/migrations';
import { WalletOrmEntity } from './entities/wallet.orm-entity';
import { WagerTransactionOrmEntity } from './entities/wager-transaction.orm-entity';
import { WalletLedgerEntryOrmEntity } from './entities/wallet-ledger-entry.orm-entity';
import { InboxMessageOrmEntity } from './entities/inbox-message.orm-entity';
import { OutboxMessageOrmEntity } from './entities/outbox-message.orm-entity';
import { Migration20261207000000_InitialSchema } from './migrations/Migration20261207000000_InitialSchema';

const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://wagering:wagering_password@localhost:5432/wagering_db';

export const ORM_ENTITIES = [
  WalletOrmEntity,
  WagerTransactionOrmEntity,
  WalletLedgerEntryOrmEntity,
  InboxMessageOrmEntity,
  OutboxMessageOrmEntity,
];

export default defineConfig({
  clientUrl: databaseUrl,
  entities: ORM_ENTITIES,
  migrations: {
    migrationsList: [
      {
        name: 'Migration20261207000000_InitialSchema',
        class: Migration20261207000000_InitialSchema,
      },
    ],
    path: 'dist/infrastructure/database/migrations',
    pathTs: 'src/infrastructure/database/migrations',
    transactional: true,
    allOrNothing: true,
    emit: 'ts',
  },
  extensions: [Migrator],
  pool: {
    min: 2,
    max: 25,
  },
  debug: false,
});
