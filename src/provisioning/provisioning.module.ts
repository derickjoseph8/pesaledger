import { Module } from '@nestjs/common';
import { ProvisioningService } from './provisioning.service';
import { RadiusService } from './radius.service';

@Module({
  providers: [ProvisioningService, RadiusService],
  exports: [ProvisioningService, RadiusService],
})
export class ProvisioningModule {}
