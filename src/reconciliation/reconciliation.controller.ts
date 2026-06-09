import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReconciliationService } from './reconciliation.service';

@ApiTags('reconciliation')
@Controller('reconciliation')
export class ReconciliationController {
  constructor(private readonly recon: ReconciliationService) {}

  @Get()
  @ApiOperation({ summary: 'Run gateway↔ledger reconciliation and return the drift report' })
  run() {
    return this.recon.reconcile();
  }
}
