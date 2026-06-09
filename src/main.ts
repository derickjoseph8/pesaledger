import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  // rawBody:true so the IPN handler can HMAC the exact bytes the provider signed.
  const app = await NestFactory.create(AppModule, { rawBody: true });

  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
  );

  const swagger = new DocumentBuilder()
    .setTitle('PesaLedger')
    .setDescription(
      'Payments + double-entry ledger microservice: SasaPay/M-Pesa STK collections, ' +
        'idempotent IPN handling, Kafka domain events, per-partner revenue splitting, ' +
        'and gateway↔ledger reconciliation.',
    )
    .setVersion('0.3.0')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swagger));

  const config = app.get(ConfigService);
  const port = config.get<number>('port')!;
  await app.listen(port);
  new Logger('Bootstrap').log(`PesaLedger listening on :${port} — Swagger at /docs`);
}

void bootstrap();
