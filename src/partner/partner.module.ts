import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AddressesModule } from '../addresses/addresses.module';
import { CommercialLead } from '../commercial/commercial-lead.entity';
import { AccountPayable } from '../finance/account-payable.entity';
import { AccountReceivable } from '../finance/account-receivable.entity';
import { Supplier } from '../finance/supplier.entity';
import { PlatformUsersModule } from '../platform-users/platform-users.module';
import { UsersModule } from '../users/users.module';
import { StorageModule } from '../storage/storage.module';
import { ModalitiesModule } from '../modalities/modalities.module';
import { CorporateModule } from '../corporate/corporate.module';
import { CorporateAuthModule } from '../corporate-auth/corporate-auth.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { PartnerController, SharedController } from './partner.controller';
import { PartnerService } from './partner.service';
import { UnitSchedule } from './unit-schedule.entity';
import { PartnerStore } from './partner-store.entity';
import { UnitScheduleService } from './unit-schedule.service';
import { UnitCoordinatesService } from './unit-coordinates.service';
import { AcafAssociatesImportService } from './acaf-associates-import.service';
import { ConnectOneTimeCheckoutService } from './connect-one-time-checkout.service';
import { PartnerStorePersistenceService } from './partner-store-persistence.service';
import { PartnerAuthModule } from '../partner-auth/partner-auth.module';
import { MemberAuthModule } from '../member-auth/member-auth.module';
import { SystemSettingsModule } from '../system-settings/system-settings.module';
import { EvolutionInstance } from '../evolution/evolution-instance.entity';
import { CompanyInvoice } from '../corporate/company-invoice.entity';
import { CompanyPaymentMethod } from '../corporate/company-payment-method.entity';
import { CompanyBenefitSchedule } from '../corporate/company-benefit-schedule.entity';
import { CorporateManagerOnboardingInvite } from '../corporate-auth/corporate-manager-onboarding-invite.entity';
import { CorporateManagerOnboardingCnpjChallenge } from '../corporate-auth/corporate-manager-onboarding-cnpj-challenge.entity';
import { CorporateTermsAcceptance } from '../partner-legal/corporate-terms-acceptance.entity';
import { AssociationsModule } from '../associations/associations.module';
import { AssociateStoreMigrationService } from '../associations/associate-store-migration.service';
import { AsaasModule } from '../asaas/asaas.module';
import { FinanceModule } from '../finance/finance.module';
import { ClinicProfessionalLink } from '../health-partner/clinic-professional-link.entity';
import { ClinicManagerAccess } from '../health-partner/clinic-manager-access.entity';
import { HealthProfessional } from '../health-partner/health-professional.entity';
import { HealthAppointment } from '../health-calendar/health-appointment.entity';
import { HealthCalendarModule } from '../health-calendar/health-calendar.module';
import { HealthConsultationSaleBackfillService } from './health-consultation-sale-backfill.service';
import { PayoutReleaseService } from './payout-release.service';

@Module({
  imports: [
    forwardRef(() => HealthCalendarModule),
    forwardRef(() => AsaasModule),
    forwardRef(() => FinanceModule),
    forwardRef(() => AssociationsModule),
    forwardRef(() => PartnerAuthModule),
    MemberAuthModule,
    TypeOrmModule.forFeature([
      UnitSchedule,
      PartnerStore,
      CommercialLead,
      AccountPayable,
      AccountReceivable,
      Supplier,
      EvolutionInstance,
      CompanyInvoice,
      CompanyPaymentMethod,
      CompanyBenefitSchedule,
      CorporateManagerOnboardingInvite,
      CorporateManagerOnboardingCnpjChallenge,
      CorporateTermsAcceptance,
      HealthProfessional,
      ClinicProfessionalLink,
      ClinicManagerAccess,
      HealthAppointment,
    ]),
    AddressesModule,
    StorageModule,
    forwardRef(() => PlatformUsersModule),
    forwardRef(() => UsersModule),
    ModalitiesModule,
    forwardRef(() => CorporateModule),
    forwardRef(() => CorporateAuthModule),
    SystemSettingsModule,
  ],
  controllers: [PartnerController, SharedController, AdminController],
  providers: [
    PartnerStorePersistenceService,
    PartnerService,
    AdminService,
    UnitScheduleService,
    UnitCoordinatesService,
    AcafAssociatesImportService,
    AssociateStoreMigrationService,
    ConnectOneTimeCheckoutService,
    HealthConsultationSaleBackfillService,
    PayoutReleaseService,
  ],
  exports: [
    UnitScheduleService,
    PartnerStorePersistenceService,
    AdminService,
    UnitCoordinatesService,
    ConnectOneTimeCheckoutService,
    HealthConsultationSaleBackfillService,
    PayoutReleaseService,
  ],
})
export class PartnerModule {}
