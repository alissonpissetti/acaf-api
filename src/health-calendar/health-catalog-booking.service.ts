import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ClinicProfessionalLink } from '../health-partner/clinic-professional-link.entity';
import { HealthPartnerService } from '../health-partner/health-partner.service';
import { HealthProfessional } from '../health-partner/health-professional.entity';
import { parseSpecialtiesJson } from '../health-partner/health-partner.types';
import { brazilSlotToIso, normalizeScheduleTimeHm } from './calendar-interval.util';
import { HealthAppointmentService } from './health-appointment.service';
import { HealthAvailabilityService, type FreeSlotDto } from './health-availability.service';
import { HealthCalendarUnitResolver } from './health-calendar-unit.util';
import { ConnectOneTimeCheckoutService } from '../partner/connect-one-time-checkout.service';
import { registerHealthConsultationSale } from '../partner/dailyPassSales';
import { PayoutReleaseService } from '../partner/payout-release.service';
import { updateStore } from '../partner/store';

@Injectable()
export class HealthCatalogBookingService {
  constructor(
    private readonly healthPartner: HealthPartnerService,
    private readonly availability: HealthAvailabilityService,
    private readonly appointments: HealthAppointmentService,
    private readonly unitResolver: HealthCalendarUnitResolver,
    @InjectRepository(HealthProfessional)
    private readonly professionals: Repository<HealthProfessional>,
    @InjectRepository(ClinicProfessionalLink)
    private readonly links: Repository<ClinicProfessionalLink>,
    private readonly oneTimeCheckout: ConnectOneTimeCheckoutService,
    private readonly payoutReleases: PayoutReleaseService,
  ) {}

  async assertCatalogOffering(professionalId: string, unitId: string) {
    const trimmedPro = professionalId.trim();
    const trimmedUnit = unitId.trim();
    const { professionals } = await this.healthPartner.catalogList();
    const row = professionals.find(
      (p) => p.professionalId === trimmedPro && p.unitId === trimmedUnit,
    );
    if (row) return row;

    const ctx = this.unitResolver.assertHealthUnit(trimmedUnit);
    if (!ctx) {
      throw new NotFoundException('Profissional ou unidade não disponível no app.');
    }
    if (trimmedPro === `unit-fallback:${trimmedUnit}`) {
      return {
        professionalId: trimmedPro,
        displayName: ctx.unit.unitName ?? ctx.network.name,
        bio: ctx.unit.description?.trim() || null,
        photoUrl: null,
        specialties: ctx.unit.modalities ?? [],
        kind: 'clinic' as const,
        unitId: trimmedUnit,
        networkId: ctx.network.id,
        networkName: ctx.network.name,
        city: ctx.unit.city,
        dailyPassPrice: ctx.unit.dailyPassPrice,
      };
    }

    const pro = await this.professionals.findOne({ where: { id: trimmedPro } });
    if (pro) {
      const link = await this.links.findOne({
        where: {
          professionalId: trimmedPro,
          unitId: trimmedUnit,
          visibleInApp: true,
          status: In(['active', 'removed']),
        },
      });
      if (link || pro.soloUnitId === trimmedUnit) {
        const specialties = parseSpecialtiesJson(pro.specialtiesJson);
        return {
          professionalId: pro.id,
          displayName: pro.displayName,
          bio: pro.bio,
          photoUrl: null,
          specialties,
          kind: link ? ('clinic' as const) : ('solo' as const),
          unitId: trimmedUnit,
          networkId: link?.networkId ?? pro.soloNetworkId,
          networkName: ctx.network.name,
          city: ctx.unit.city,
          dailyPassPrice:
            link?.dailyPassPrice != null ? Number(link.dailyPassPrice) : ctx.unit.dailyPassPrice,
        };
      }
    }
    throw new NotFoundException('Profissional ou unidade não disponível no app.');
  }

  async resolveProfessionalUserId(professionalId: string, unitId: string): Promise<string> {
    if (professionalId.startsWith('unit-fallback:')) {
      const id = await this.unitResolver.resolveProfessionalUserIdForUnit(unitId);
      if (!id) {
        throw new BadRequestException(
          'Ainda não há profissional com agenda nesta unidade. Configure no portal saúde.',
        );
      }
      return id;
    }
    const pro = await this.professionals.findOne({ where: { id: professionalId } });
    if (!pro?.userId) {
      throw new BadRequestException('Profissional sem conta vinculada para agenda.');
    }
    return pro.userId;
  }

  async listPublicFreeSlots(
    professionalId: string,
    unitId: string,
    from: string,
    to: string,
    specialtyHint?: string,
  ): Promise<FreeSlotDto[]> {
    await this.assertCatalogOffering(professionalId, unitId);
    let slots: FreeSlotDto[] = await this.availability.listFreeSlots(unitId, from, to);

    const hint = specialtyHint?.trim().toLowerCase();
    if (hint && slots.length) {
      const narrowed = slots.filter((s) => {
        const mod = s.modality.trim().toLowerCase();
        return !mod || mod === hint || mod.includes(hint) || hint.includes(mod);
      });
      if (narrowed.length) slots = narrowed;
    }
    const nowMs = Date.now();
    return slots.filter(
      (s) => new Date(brazilSlotToIso(s.occurrenceDate, s.startTime)).getTime() >= nowMs,
    );
  }

  async bookForMember(
    patientUserId: string,
    professionalId: string,
    unitId: string,
    body: {
      occurrenceDate: string;
      startTime: string;
      endTime: string;
      specialty?: string;
      notes?: string;
      oneTimePaymentId?: string;
    },
  ) {
    const offering = await this.assertCatalogOffering(professionalId, unitId);
    const paymentId = body.oneTimePaymentId?.trim();
    if (!paymentId) {
      throw new BadRequestException(
        'Confirme o pagamento (PIX ou cartão) antes de reservar a consulta.',
      );
    }
    const price = offering.dailyPassPrice != null ? Number(offering.dailyPassPrice) : 0;
    if (!Number.isFinite(price) || price <= 0) {
      throw new BadRequestException('Consulta sem valor configurado. Fale com a clínica.');
    }
    await this.oneTimeCheckout.consumeForHealthBooking(patientUserId, paymentId, price);
    const professionalUserId = await this.resolveProfessionalUserId(professionalId, unitId);
    const date = body.occurrenceDate?.trim();
    const startTime = body.startTime?.trim();
    const endTime = body.endTime?.trim();
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BadRequestException('Data inválida.');
    }
    if (!startTime || !endTime) {
      throw new BadRequestException('Horário inválido.');
    }

    const startHm = normalizeScheduleTimeHm(startTime);
    const endHm = normalizeScheduleTimeHm(endTime);
    const dayFree = await this.availability.listFreeSlots(unitId, date, date);
    const stillFree = dayFree.some(
      (s) =>
        s.occurrenceDate === date &&
        normalizeScheduleTimeHm(s.startTime) === startHm &&
        normalizeScheduleTimeHm(s.endTime) === endHm,
    );
    if (!stillFree) {
      throw new BadRequestException(
        'Horário indisponível. Escolha outro horário ou atualize a lista.',
      );
    }

    const startAt = brazilSlotToIso(date, startHm);
    const endAt = brazilSlotToIso(date, endHm);
    if (new Date(startAt).getTime() < Date.now()) {
      throw new BadRequestException('Este horário já passou. Escolha outro.');
    }
    const specialty =
      body.specialty?.trim() ||
      offering.specialties[0]?.trim() ||
      '';

    const appointment = await this.appointments.createPatientAppointment(patientUserId, {
      unitId,
      professionalUserId,
      startAt,
      endAt,
      specialty,
      notes: body.notes,
      connectOneTimePaymentId: paymentId,
    });

    updateStore((store) => {
      registerHealthConsultationSale(store, {
        unitId,
        holderName: appointment.patientName,
        pricePaid: price,
        occurrenceDate: date,
        appointmentStartAt: startAt,
        appointmentEndAt: endAt,
        professionalName: offering.displayName,
        specialty,
        connectOneTimePaymentId: paymentId,
        requireAttendance: true,
      });
    });
    // Datas de compensação (Asaas) → saldo de saque do profissional/unidade.
    void this.payoutReleases.refreshForConnectPayment(paymentId).catch(() => undefined);

    return appointment;
  }

  async cancelForMember(patientUserId: string, appointmentId: string) {
    const id = appointmentId.trim();
    const row = await this.appointments.findPatientAppointment(patientUserId, id);
    if (!row) {
      throw new NotFoundException('Agendamento não encontrado.');
    }
    if (row.status === 'cancelled') {
      return { ok: true as const, refund: { ok: true as const, alreadyDone: true as const } };
    }
    this.appointments.ensurePatientCancelAllowed(row, 8);

    const connectPaymentId = row.connectOneTimePaymentId?.trim();
    if (connectPaymentId) {
      const refund = await this.oneTimeCheckout.refundHealthBookingPayment(
        patientUserId,
        connectPaymentId,
      );
      if (!refund.ok) {
        throw new BadRequestException(
          refund.message || 'Não foi possível estornar o pagamento. A consulta não foi cancelada.',
        );
      }
      this.payoutReleases.markReversed(connectPaymentId);
      await this.appointments.applyPatientCancellation(row, patientUserId);
      return { ok: true as const, refund: { ok: true as const } };
    }

    await this.appointments.applyPatientCancellation(row, patientUserId);
    return { ok: true as const, refund: { ok: true as const, skipped: true as const } };
  }
}