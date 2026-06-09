import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

/**
 * Shape of the SasaPay IPN callback. We deliberately keep validation loose on the body
 * (providers add fields) and lean on the HMAC signature + our own MerchantRequestID for
 * trust and correlation, not on the body schema.
 */
export class SasaPayIpnDto {
  @ApiProperty({ example: '0', description: '0 = success' })
  @IsString()
  ResultCode!: string;

  @ApiProperty({ example: 'The service request is processed successfully.' })
  @IsOptional()
  @IsString()
  ResultDesc?: string;

  @ApiProperty({ example: 'mr_8f2k9q', description: 'Echoed MerchantRequestID we sent' })
  @IsString()
  MerchantRequestID!: string;

  @ApiProperty({ example: 'ws_CO_123', required: false })
  @IsOptional()
  @IsString()
  CheckoutRequestID?: string;

  @ApiProperty({ example: 'QFG7H8I9JK', required: false, description: 'Provider receipt / transaction code' })
  @IsOptional()
  @IsString()
  TransactionReceipt?: string;

  @ApiProperty({ example: '1500.00', required: false })
  @IsOptional()
  @IsString()
  Amount?: string;
}
