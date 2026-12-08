import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';

export function configureNestApp(app: Awaited<ReturnType<typeof NestFactory.create>>): void {
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  configureNestApp(app);

  const port = Number.parseInt(process.env.PORT ?? '3000', 10);
  await app.listen(port);
}

if (require.main === module) {
  void bootstrap();
}
