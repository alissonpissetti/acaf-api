import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MailModule } from '../mail/mail.module';
import { SmsModule } from '../sms/sms.module';
import { UsersModule } from '../users/users.module';
import { User } from '../users/user.entity';
import { CorporateAuthModule } from '../corporate-auth/corporate-auth.module';
import { CompanyAccess } from './company-access.entity';
import { CompanyEmployee } from './company-employee.entity';
import { CompanyInvite } from './company-invite.entity';
import { CompanyInvoice } from './company-invoice.entity';
import { CompanyPaymentMethod } from './company-payment-method.entity';
import { Company } from './company.entity';
import { CompanyBenefitSchedule } from './company-benefit-schedule.entity';
import { CorporateBenefitPolicyService } from './corporate-benefit-policy.service';
import { CorporateBenefitAsaasSyncService } from './corporate-benefit-asaas-sync.service';
import { CorporateAccessService } from './corporate-access.service';
import { CorporateCompaniesService } from './corporate-companies.service';
import { CorporateController } from './corporate.controller';
import { CorporateEmployeesService } from './corporate-employees.service';
import { CorporateInvoicesService } from './corporate-invoices.service';
import { CorporateMonthlyStatementsService } from './corporate-monthly-statements.service';
import { CorporateInvoiceCheckoutService } from './corporate-invoice-checkout.service';
import { CorporateCompanyPaymentService } from './corporate-company-payment.service';
import { CorporatePublicController } from './corporate-public.controller';
import { AsaasModule } from '../asaas/asaas.module';

@Module({
  imports: [
    forwardRef(() => AsaasModule),
    TypeOrmModule.forFeature([
      Company,
      CompanyAccess,
      CompanyEmployee,
      CompanyInvite,
      CompanyInvoice,
      CompanyPaymentMethod,
      CompanyBenefitSchedule,
      User,
    ]),
    forwardRef(() => UsersModule),
    MailModule,
    SmsModule,
    forwardRef(() => CorporateAuthModule),
  ],
  controllers: [CorporateController, CorporatePublicController],
  providers: [
    CorporateAccessService,
    CorporateCompaniesService,
    CorporateEmployeesService,
    CorporateInvoicesService,
    CorporateMonthlyStatementsService,
    CorporateInvoiceCheckoutService,
    CorporateCompanyPaymentService,
    CorporateBenefitPolicyService,
    CorporateBenefitAsaasSyncService,
  ],
  exports: [
    CorporateAccessService,
    CorporateCompaniesService,
    CorporateEmployeesService,
    CorporateInvoicesService,
    CorporateMonthlyStatementsService,
    CorporateInvoiceCheckoutService,
    CorporateCompanyPaymentService,
    CorporateBenefitPolicyService,
    CorporateBenefitAsaasSyncService,
  ],
})
export class CorporateModule {}
