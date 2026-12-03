import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { CorporateJwtAuthGuard } from '../corporate-auth/corporate-jwt-auth.guard';
import { CORPORATE_LEGAL_SLUG_ONBOARDING } from './partner-legal.constants';
import { PartnerLegalTermsService } from './partner-legal-terms.service';

type CorporateLegalRequest = Request & {
  user: { userId: string; companyId: string; companyIds: string[] };
};

@ApiTags('Corporativo · Termos')
@Controller('corporate/legal-terms')
export class CorporateLegalTermsController {
  constructor(private readonly terms: PartnerLegalTermsService) {}

  @Get('onboarding')
  getOnboardingTerms() {
    return this.terms.getPublishedPublic(CORPORATE_LEGAL_SLUG_ONBOARDING);
  }

  @Get('onboarding/render')
  @UseGuards(CorporateJwtAuthGuard)
  @ApiBearerAuth('corporate-jwt')
  renderOnboardingTerms(@Req() req: CorporateLegalRequest) {
    return this.terms.renderCorporateOnboardingTermsForManager(req.user.userId, req.user.companyId);
  }

  @Get('onboarding/acceptance')
  @UseGuards(CorporateJwtAuthGuard)
  @ApiBearerAuth('corporate-jwt')
  onboardingAcceptanceStatus(@Req() req: CorporateLegalRequest) {
    return this.terms.getCorporateAcceptanceStatus(
      req.user.userId,
      req.user.companyId,
      CORPORATE_LEGAL_SLUG_ONBOARDING,
    );
  }

  @Post('onboarding/accept')
  @UseGuards(CorporateJwtAuthGuard)
  @ApiBearerAuth('corporate-jwt')
  acceptOnboardingTerms(
    @Req() req: CorporateLegalRequest,
    @Body()
    body: {
      signedName: string;
      signedDocument: string;
      signatureImageBase64?: string | null;
    },
  ) {
    return this.terms.acceptCorporateCurrentTerms(
      req.user.userId,
      req.user.companyId,
      CORPORATE_LEGAL_SLUG_ONBOARDING,
      body,
      req,
    );
  }
}