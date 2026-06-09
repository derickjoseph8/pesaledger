import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsOptional, IsPositive, IsString, Matches } from 'class-validator';

export class InitiateCollectionDto {
  @ApiProperty({ example: 'sub_8f2k9q', description: 'Subscriber id to collect against' })
  @IsString()
  subscriberId!: string;

  @ApiProperty({ example: 150000, description: 'Amount in minor units (cents). 150000 = KES 1,500.00' })
  @IsInt()
  @IsPositive()
  amountCents!: number;

  @ApiProperty({ example: 'cyc_0a1b2c', required: false, description: 'Billing cycle being settled' })
  @IsOptional()
  @IsString()
  billingCycleId?: string;

  @ApiProperty({ example: '254712345678', description: 'Payer MSISDN (E.164, no +)' })
  @Matches(/^254\d{9}$/, { message: 'msisdn must be a Kenyan E.164 number, e.g. 254712345678' })
  msisdn!: string;
}
