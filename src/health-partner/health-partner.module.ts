import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PartnerAuthModule } from '../partner-auth/partner-auth.module';
import { PartnerOnboardingInvite } from '../partner-auth/partner-onboarding-invite.entity';
import { PartnerModule } from '../partner/partner.module';
import { PlatformUsersModule } from '../platform-users/platform-users.module';
import { UsersModule } from '../users/users.module';
import { ProfessionalCalendarConnection } from '../health-calendar/professional-calendar-connection.entity';
import { ClinicManagerAccess } from './clinic-manager-access.entity';
import { ClinicProfessionalLink } from './clinic-professional-link.entity';
import { HealthProfessional } from './health-professional.entity';
import { HealthPartnerAccessService } from './health-partner-access.service';
import {
  HealthPartnerAdminController,
  HealthPartnerPortalController,
  HealthPartnerPublicController,
} from './health-partner.controller';
import { MemberAuthModule } from '../member-auth/member-auth.module';
import { HealthCalendarModule } from '../health-calendar/health-calendar.module';
import { HealthPartnerService } from './health-partner.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      HealthProfessional,
      ClinicProfessionalLink,
      ClinicManagerAccess,
      PartnerOnboardingInvite,
      ProfessionalCalendarConnection,
    ]),
    forwardRef(() => PartnerAuthModule),
    forwardRef(() => PartnerModule),
    PlatformUsersModule,
    forwardRef(() => UsersModule),
    forwardRef(() => HealthCalendarModule),
    forwardRef(() => MemberAuthModule),
  ],
  controllers: [
    HealthPartnerPublicController,
    HealthPartnerPortalController,
    HealthPartnerAdminController,
  ],
  providers: [HealthPartnerAccessService, HealthPartnerService],
  exports: [HealthPartnerAccessService, HealthPartnerService],
})
export class HealthPartnerModule {}