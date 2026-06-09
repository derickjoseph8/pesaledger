import { Body, Controller, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { BillingService } from './billing.service';

@ApiTags('billing')
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Post('subscriptions/:id/cycles')
  @ApiOperation({ summary: 'Open the next billing cycle for a subscription' })
  openCycle(@Param('id') id: string) {
    return this.billing.openNextCycle(id);
  }

  @Post('sweep')
  @ApiOperation({ summary: 'Run the due/grace/suspend sweep on demand (same path the cron uses)' })
  sweep(@Body() body: { now?: string }) {
    return this.billing.runDueSweep(body.now ? new Date(body.now) : undefined);
  }
}
