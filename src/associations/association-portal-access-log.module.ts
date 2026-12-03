import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AssociationPortalAccessLog } from './association-portal-access-log.entity';
import { AssociationPortalAccessLogService } from './association-portal-access-log.service';

@Module({
  imports: [TypeOrmModule.forFeature([AssociationPortalAccessLog])],
  providers: [AssociationPortalAccessLogService],
  exports: [AssociationPortalAccessLogService],
})
export class AssociationPortalAccessLogModule {}