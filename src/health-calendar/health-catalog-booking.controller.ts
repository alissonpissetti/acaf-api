import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { MemberJwtAuthGuard } from '../member-auth/member-jwt-auth.guard';
import { HealthCatalogBookingService } from './health-catalog-booking.service';

type MemberRequest = Request & { user: { userId: string } };

@ApiTags('Saúde · Catálogo (app)')
@Controller()
export class HealthCatalogBookingController {
  constructor(private readonly booking: HealthCatalogBookingService) {}

  @Get('catalog/health/professionals/:professionalId/units/:unitId/availability')
  @ApiOperation({ summary: 'Horários livres para agendar com o profissional na unidade' })
  async availability(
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
    const slots = await this.booking.listPublicFreeSlots(
      professionalId,
      unitId,
      fromDate,
      toDate,
      specialty,
    );
    return { slots };
  }

  @Post('catalog/health/professionals/:professionalId/units/:unitId/appointments')
  @UseGuards(MemberJwtAuthGuard)
  @ApiBearerAuth('member-jwt')
  @ApiOperation({ summary: 'Confirma agendamento (paciente logado no app)' })
  book(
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
    return this.booking.bookForMember(req.user.userId, professionalId, unitId, body);
  }
}