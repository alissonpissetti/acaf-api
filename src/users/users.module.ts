import { Module, forwardRef } from '@nestjs/common';
import { AsaasModule } from '../asaas/asaas.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JobPosition } from '../access-control/job-position.entity';
import { UserGroup } from '../access-control/user-group.entity';
import { StorageModule } from '../storage/storage.module';
import { PlatformUser } from '../platform-users/platform-user.entity';
import { UnitPartnerAccess } from '../platform-users/unit-partner-access.entity';
import { AccessControlModule } from '../access-control/access-control.module';
import { Association } from '../associations/association.entity';
import { CompanyAccess } from '../corporate/company-access.entity';
import { Company } from '../corporate/company.entity';
import { AssociationsModule } from '../associations/associations.module';
import { User } from './user.entity';
import { UsersController } from './users.controller';
import { UsersMigrationService } from './users-migration.service';
import { UsersStoreSyncService } from './users-store-sync.service';
import { UsersService } from './users.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      PlatformUser,
      UnitPartnerAccess,
      UserGroup,
      JobPosition,
      Association,
      CompanyAccess,
      Company,
    ]),
    AccessControlModule,
    forwardRef(() => AssociationsModule),
    StorageModule,
    forwardRef(() => AsaasModule),
  ],
  controllers: [UsersController],
  providers: [UsersService, UsersMigrationService, UsersStoreSyncService],
  exports: [UsersService, UsersStoreSyncService],
})
export class UsersModule {}
