import { Module } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { RevenueSplitService } from './revenue-split.service';

@Module({
  providers: [LedgerService, RevenueSplitService],
  exports: [LedgerService, RevenueSplitService],
})
export class LedgerModule {}
