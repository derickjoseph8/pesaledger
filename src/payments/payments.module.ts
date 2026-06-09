import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { SasaPayClient } from './providers/sasapay.client';

@Module({
  imports: [LedgerModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, SasaPayClient],
  exports: [PaymentsService],
})
export class PaymentsModule {}
