import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessControlModule } from '../access-control/access-control.module';
import { Permission } from '../access-control/permission.entity';
import { PlatformUsersModule } from '../platform-users/platform-users.module';
import { PartnerModule } from '../partner/partner.module';
import { Association } from './association.entity';
import { AssociationPortalAccessLog } from './association-portal-access-log.entity';
import { AssociationPortalAccessLogModule } from './association-portal-access-log.module';
import { AssociationMemberConsultClient } from './association-member-consult.client';
import { AssociationMemberConsultSyncScheduler } from './association-member-consult-sync.scheduler';
import { AssociationMemberConsultSyncService } from './association-member-consult-sync.service';
import { AssociationsController } from './associations.controller';
import { AssociationsService } from './associations.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Association, Permission, AssociationPortalAccessLog]),
    AccessControlModule,
    PlatformUsersModule,
    AssociationPortalAccessLogModule,
    forwardRef(() => PartnerModule),
  ],
  controllers: [AssociationsController],
  providers: [
    AssociationsService,
    AssociationMemberConsultClient,
    AssociationMemberConsultSyncService,
    AssociationMemberConsultSyncScheduler,
  ],
  exports: [AssociationsService, AssociationPortalAccessLogModule],
})
export class AssociationsModule {}
