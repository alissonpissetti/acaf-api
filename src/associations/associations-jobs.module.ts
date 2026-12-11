import { Module } from '@nestjs/common';
import { AssociationMemberConsultSyncScheduler } from './association-member-consult-sync.scheduler';
import { AssociationsModule } from './associations.module';

@Module({
  imports: [AssociationsModule],
  providers: [AssociationMemberConsultSyncScheduler],
})
export class AssociationsJobsModule {}