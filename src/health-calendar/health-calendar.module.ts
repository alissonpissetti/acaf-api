import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClinicProfessionalLink } from '../health-partner/clinic-professional-link.entity';
import { HealthPartnerModule } from '../health-partner/health-partner.module';
import { HealthProfessional } from '../health-partner/health-professional.entity';
import { PartnerAuthModule } from '../partner-auth/partner-auth.module';
import { PartnerModule } from '../partner/partner.module';
import { UsersModule } from '../users/users.module';
import { CalendarCryptoService } from './calendar-crypto.service';
import { ExternalCalendarBlock } from './external-calendar-block.entity';
import { GoogleCalendarOAuthService } from './google-calendar-oauth.service';
import { GoogleCalendarSyncService } from './google-calendar-sync.service';
import { GoogleCalendarWatchService } from './google-calendar-watch.service';
import { GoogleCalendarWebhookController } from './google-calendar-webhook.controller';
import { HealthAppointment } from './health-appointment.entity';
import { HealthAppointmentService } from './health-appointment.service';
import { HealthAttendanceService } from './health-attendance.service';
import { HealthAvailabilityService } from './health-availability.service';
import { MemberAuthModule } from '../member-auth/member-auth.module';
import { HealthCatalogBookingService } from './health-catalog-booking.service';
import { HealthCalendarController } from './health-calendar.controller';
import { HealthCalendarUnitResolver } from './health-calendar-unit.util';
import { HealthPatientSearchService } from './health-patient-search.service';
import { IcalSubscriptionService } from './ical-subscription.service';
import { ProfessionalCalendarConnection } from './professional-calendar-connection.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProfessionalCalendarConnection,
      ExternalCalendarBlock,
      HealthAppointment,
      ClinicProfessionalLink,
      HealthProfessional,
    ]),
    forwardRef(() => PartnerModule),
    forwardRef(() => PartnerAuthModule),
    forwardRef(() => HealthPartnerModule),
    forwardRef(() => UsersModule),
    forwardRef(() => MemberAuthModule),
  ],
  controllers: [HealthCalendarController, GoogleCalendarWebhookController],
  providers: [
    CalendarCryptoService,
    GoogleCalendarOAuthService,
    GoogleCalendarWatchService,
    GoogleCalendarSyncService,
    IcalSubscriptionService,
    HealthAvailabilityService,
    HealthAppointmentService,
    HealthCalendarUnitResolver,
    HealthPatientSearchService,
    HealthCatalogBookingService,
    HealthAttendanceService,
  ],
  exports: [
    GoogleCalendarSyncService,
    GoogleCalendarWatchService,
    IcalSubscriptionService,
    HealthAvailabilityService,
    HealthAppointmentService,
    HealthCatalogBookingService,
    HealthAttendanceService,
  ],
})
export class HealthCalendarModule {}