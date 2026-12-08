import 'reflect-metadata';
import { MikroORM } from '@mikro-orm/postgresql';
import mikroOrmConfig from './mikro-orm.config';

async function run(): Promise<void> {
  const command = process.argv[2] ?? 'up';
  const orm = await MikroORM.init(mikroOrmConfig);

  try {
    const migrator = orm.getMigrator();

    switch (command) {
      case 'up': {
        const executed = await migrator.up();
        console.log(
          executed.length > 0
            ? `Applied migrations: ${executed.map((m) => m.name).join(', ')}`
            : 'No pending migrations to apply.',
        );
        break;
      }
      case 'down': {
        const reverted = await migrator.down();
        const names = Array.isArray(reverted)
          ? reverted.map((m) => m.name).join(', ')
          : String((reverted as { name?: string })?.name ?? 'latest');
        console.log(`Reverted migration: ${names || 'none'}`);
        break;
      }
      case 'pending': {
        const pending = await migrator.getPendingMigrations();
        console.log(
          pending.length > 0
            ? `Pending migrations: ${pending.map((m) => m.name).join(', ')}`
            : 'No pending migrations.',
        );
        break;
      }
      case 'create': {
        const res = await migrator.createMigration();
        console.log(`Created migration: ${res.fileName}`);
        break;
      }
      default:
        throw new Error(`Unknown migration command: "${command}". Expected up | down | pending | create`);
    }
  } finally {
    await orm.close(true);
  }
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
