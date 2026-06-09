import { Body, Controller, Headers, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { PaymentsService } from './payments.service';
import { InitiateCollectionDto } from './dto/initiate-collection.dto';
import { SasaPayIpnDto } from './dto/sasapay-ipn.dto';

@ApiTags('payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('collections')
  @ApiOperation({ summary: 'Initiate a SasaPay STK-push collection against a subscriber' })
  initiate(@Body() dto: InitiateCollectionDto) {
    return this.payments.initiateCollection(dto);
  }

  @Post('ipn/sasapay')
  @ApiOperation({ summary: 'SasaPay IPN callback (HMAC-verified, idempotent)' })
  async ipn(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-sasapay-signature') signature: string,
    @Body() body: SasaPayIpnDto,
  ) {
    // rawBody is captured by enabling { rawBody: true } at bootstrap — we must HMAC the
    // exact bytes SasaPay signed, not a re-serialised object.
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(body));
    return this.payments.handleSasaPayIpn(raw, signature, body);
  }
}
