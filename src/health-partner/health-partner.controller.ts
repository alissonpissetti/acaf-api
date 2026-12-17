import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { MemberJwtAuthGuard } from '../member-auth/member-jwt-auth.guard';
import { PartnerJwtAuthGuard } from '../partner-auth/partner-jwt-auth.guard';
import { HealthCatalogBookingService } from '../health-calendar/health-catalog-booking.service';
import { HealthPartnerService } from './health-partner.service';

type AuthedRequest = Request & { user: { userId: string } };
type MemberRequest = Request & { user: { userId: string } };
type PartnerRequest = Request & {
  user: { platformUserId: string; userId: string; unitIds: string[] };
};

@ApiTags('Saúde · Profissionais')
@Controller()
export class HealthPartnerPublicController {
  constructor(
    private readonly health: HealthPartnerService,
    private readonly catalogBooking: HealthCatalogBookingService,
  ) {}

  @Get('catalog/health/professionals')
  catalogProfessionals(@Query('city') city?: string, @Query('q') q?: string) {
    return this.health.catalogList({ city, q });
  }

  @Get('catalog/health/professionals/:professionalId')
  catalogProfessional(@Param('professionalId') professionalId: string) {
    return this.health.catalogDetail(professionalId);
  }

  @Get('catalog/health/professionals/:professionalId/units/:unitId/availability')
  catalogProfessionalAvailability(
    @Param('professionalId') professionalId: string,
    @Param('unitId') unitId: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('specialty') specialty?: string,
  ) {
    const fromDate = from?.trim();
    const toDate = to?.trim();
    if (!fromDate || !toDate) {
      return { slots: [] };
    }
    return this.catalogBooking
      .listPublicFreeSlots(professionalId, unitId, fromDate, toDate, specialty)
      .then((slots) => ({ slots }));
  }

  @Post('catalog/health/professionals/:professionalId/units/:unitId/appointments')
  @UseGuards(MemberJwtAuthGuard)
  @ApiBearerAuth('member-jwt')
  catalogBookAppointment(
    @Req() req: MemberRequest,
    @Param('professionalId') professionalId: string,
    @Param('unitId') unitId: string,
    @Body()
    body: {
      occurrenceDate: string;
      startTime: string;
      endTime: string;
      specialty?: string;
      notes?: string;
      oneTimePaymentId?: string;
    },
  ) {
    return this.catalogBooking.bookForMember(req.user.userId, professionalId, unitId, body);
  }

  @Post('catalog/health/appointments/:appointmentId/cancel')
  @UseGuards(MemberJwtAuthGuard)
  @ApiBearerAuth('member-jwt')
  catalogCancelPatientAppointment(
    @Req() req: MemberRequest,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.catalogBooking.cancelForMember(req.user.userId, appointmentId);
  }
}

@ApiTags('Saúde · Portal parceiro')
@ApiBearerAuth('partner-jwt')
@Controller('partner/health')
export class HealthPartnerPortalController {
  constructor(private readonly health: HealthPartnerService) {}

  @Get('session')
  @UseGuards(PartnerJwtAuthGuard)
  session(@Req() req: PartnerRequest) {
    return this.health.sessionForUser(req.user.platformUserId);
  }

  @Get('me/profile')
  @UseGuards(PartnerJwtAuthGuard)
  myProfile(@Req() req: PartnerRequest) {
    return this.health.getMyProfile(req.user.platformUserId);
  }

  @Patch('me/profile')
  @UseGuards(PartnerJwtAuthGuard)
  patchMyProfile(
    @Req() req: PartnerRequest,
    @Body()
    body: {
      displayName?: string;
      bio?: string | null;
      specialties?: string[];
      publicListing?: boolean;
    },
  ) {
    return this.health.updateMyProfile(req.user.platformUserId, body);
  }

  @Get('clinic/:networkId/professionals')
  @UseGuards(PartnerJwtAuthGuard)
  listClinicProfessionals(@Req() req: PartnerRequest, @Param('networkId') networkId: string) {
    return this.health.clinicListProfessionals(req.user.platformUserId, networkId);
  }

  /** Gestor ou secretária: status do Google Agenda de cada profissional vinculado. */
  @Get('clinic/:networkId/professionals/calendar-status')
  @UseGuards(PartnerJwtAuthGuard)
  clinicProfessionalsCalendarStatus(
    @Req() req: PartnerRequest,
    @Param('networkId') networkId: string,
  ) {
    return this.health.clinicProfessionalsCalendarStatus(req.user.platformUserId, networkId);
  }

  @Post('clinic/:networkId/onboarding/register-self')
  @UseGuards(PartnerJwtAuthGuard)
  registerSelfAsProfessional(
    @Req() req: PartnerRequest,
    @Param('networkId') networkId: string,
    @Body()
    body: {
      displayName?: string;
      specialties?: string[];
      dailyPassPrice?: number;
      visibleInApp?: boolean;
    },
  ) {
    return this.health.clinicRegisterManagerAsProfessional(req.user.platformUserId, networkId, body);
  }

  @Post('clinic/:networkId/professionals')
  @UseGuards(PartnerJwtAuthGuard)
  createClinicProfessional(
    @Req() req: PartnerRequest,
    @Param('networkId') networkId: string,
    @Body()
    body: {
      displayName: string;
      specialties?: string[];
      visibleInApp?: boolean;
      dailyPassPrice?: number;
      email?: string;
    },
  ) {
    return this.health.clinicCreateProfessionalInvite(req.user.platformUserId, networkId, body);
  }

  @Patch('clinic/:networkId/professionals/:linkId')
  @UseGuards(PartnerJwtAuthGuard)
  patchClinicLink(
    @Req() req: PartnerRequest,
    @Param('networkId') networkId: string,
    @Param('linkId') linkId: string,
    @Body()
    body: {
      visibleInApp?: boolean;
      dailyPassPrice?: number;
      status?: 'active' | 'removed';
      issueInvite?: boolean;
    },
  ) {
    return this.health.clinicPatchLink(req.user.platformUserId, networkId, linkId, body);
  }

  /** Alias legado — preferir PATCH com `{ issueInvite: true }`. */
  @Post('clinic/:networkId/professionals/:linkId/invite')
  @UseGuards(PartnerJwtAuthGuard)
  resendClinicProfessionalInvite(
    @Req() req: PartnerRequest,
    @Param('networkId') networkId: string,
    @Param('linkId') linkId: string,
  ) {
    return this.health.clinicResendClinicProfessionalInvite(req.user.platformUserId, networkId, linkId);
  }

  @Delete('clinic/:networkId/professionals/:linkId')
  @UseGuards(PartnerJwtAuthGuard)
  removeClinicLink(
    @Req() req: PartnerRequest,
    @Param('networkId') networkId: string,
    @Param('linkId') linkId: string,
  ) {
    return this.health.clinicPatchLink(req.user.platformUserId, networkId, linkId, {
      status: 'removed',
    });
  }
}

@ApiTags('Saúde · Admin')
@Controller('admin/health')
@UseGuards(JwtAuthGuard)
export class HealthPartnerAdminController {
  constructor(private readonly health: HealthPartnerService) {}

  @Post('invites/solo-professional')
  soloProfessionalInvite(@Req() req: AuthedRequest) {
    return this.health.adminCreateSoloProfessionalInvite(req.user.userId);
  }

  @Post('networks/:networkId/invites/clinic-manager')
  clinicManagerInvite(@Req() req: AuthedRequest, @Param('networkId') networkId: string) {
    return this.health.adminCreateClinicManagerInvite(networkId, req.user.userId);
  }

  @Get('professionals/lookup')
  lookupProfessionalEmail(@Query('email') email?: string) {
    return this.health.adminLookupProfessionalEmail(email ?? '');
  }

  @Get('networks/:networkId/managers')
  listClinicManagers(@Param('networkId') networkId: string) {
    return this.health.adminListClinicManagers(networkId);
  }

  @Delete('networks/:networkId/managers/:userId')
  removeClinicManager(@Param('networkId') networkId: string, @Param('userId') userId: string) {
    return this.health.adminRemoveClinicManager(networkId, userId);
  }

  @Get('networks/:networkId/staff')
  listClinicStaff(@Param('networkId') networkId: string) {
    return this.health.adminListClinicStaff(networkId);
  }

  @Post('networks/:networkId/staff')
  createClinicStaff(
    @Req() req: AuthedRequest,
    @Param('networkId') networkId: string,
    @Body() body: { email?: string },
  ) {
    return this.health.adminCreateClinicStaff(networkId, req.user.userId, body ?? {});
  }

  @Delete('networks/:networkId/staff/:userId')
  removeClinicStaff(@Param('networkId') networkId: string, @Param('userId') userId: string) {
    return this.health.adminRemoveClinicStaff(networkId, userId);
  }

  @Get('networks/:networkId/professionals')
  listClinicProfessionals(@Param('networkId') networkId: string) {
    return this.health.adminListClinicProfessionals(networkId);
  }

  @Post('networks/:networkId/professionals')
  createClinicProfessional(
    @Req() req: AuthedRequest,
    @Param('networkId') networkId: string,
    @Body()
    body: {
      displayName: string;
      specialties?: string[];
      visibleInApp?: boolean;
      dailyPassPrice?: number;
      email?: string;
    },
  ) {
    return this.health.adminCreateClinicProfessional(networkId, body, req.user.userId);
  }

  @Post('networks/:networkId/professionals/:linkId/invite')
  resendClinicProfessionalInvite(
    @Req() req: AuthedRequest,
    @Param('networkId') networkId: string,
    @Param('linkId') linkId: string,
  ) {
    return this.health.adminResendClinicProfessionalInvite(networkId, linkId, req.user.userId);
  }

  @Delete('networks/:networkId/professionals/:linkId')
  removeClinicProfessional(
    @Param('networkId') networkId: string,
    @Param('linkId') linkId: string,
  ) {
    return this.health.adminRemoveClinicProfessionalLink(networkId, linkId);
  }
}