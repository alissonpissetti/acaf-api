import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessControlModule } from '../access-control/access-control.module';
import { CorporateModule } from '../corporate/corporate.module';
import { PartnerAuthModule } from '../partner-auth/partner-auth.module';
import { UsersModule } from '../users/users.module';
import { CorporateLegalTermsController } from './corporate-legal-terms.controller';
import { CorporateTermsAcceptance } from './corporate-terms-acceptance.entity';
import { PartnerLegalDocument } from './partner-legal-document.entity';
import { PartnerLegalTermsAdminController } from './partner-legal-terms-admin.controller';
import { PartnerLegalTermsController } from './partner-legal-terms.controller';
import { PartnerLegalTermsService } from './partner-legal-terms.service';
import { PartnerTermsAcceptance } from './partner-terms-acceptance.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([PartnerLegalDocument, PartnerTermsAcceptance, CorporateTermsAcceptance]),
    AccessControlModule,
    PartnerAuthModule,
    forwardRef(() => CorporateModule),
    UsersModule,
  ],
  controllers: [PartnerLegalTermsAdminController, PartnerLegalTermsController, CorporateLegalTermsController],
  providers: [PartnerLegalTermsService],
  exports: [PartnerLegalTermsService],
})
export class PartnerLegalModule {}
