import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Response } from 'express';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AccountReceivable } from '../finance/account-receivable.entity';
import {
  CONNECT_RECEIVABLE_CATEGORY_SUBSCRIPTION,
  CONNECT_RECEIVABLE_CATEGORY_UPGRADE,
} from '../asaas/connect-finance-receivable';
import type { UnitScope } from './aggregatePayout';
import { applySuccessfulCheckIn, duplicateCheckInTodayMessage, normalizeHolderKey, requestGeoCheckIn as processGeoCheckInRequest, validateCheckInCode } from './checkIn';
import { syncAssociateRepasseState } from './associateRepasseHysteresis';
import {
  approvePendingCheckIn,
  dismissPendingCheckIn,
  pendingForUnit,
} from './pendingCheckIn';
import {
  cancelReservation,
  createReservation,
  getAvailability,
  buildOccurrenceKey,
  getScheduledModalities,
  markReservationCheckedIn,
  reservationsForHolder,
  reservationsForUnitDate,
  reservationsForUnitRange,
  templateHasFutureReservations,
} from './modalitySchedule';
import {
  expandDailyPassOffers,
  normalizeDailyPassPricingRules,
  resolveDailyPassOffer,
  validateDailyPassPricingRules,
} from './dailyPassPricing';
import { ModalitiesService } from '../modalities/modalities.service';
import {
  getCheckInMaxRadiusKmFromMemory,
  getGymSwitchMinCheckinsAtUnitFromMemory,
  getHealthFeePercentFromMemory,
} from '../system-settings/system-settings.service';
import { getDomain, loadStore, updateStore } from './store';
import { pickPublicDomain } from './public-domain';
import { createEmptyStore } from './store-normalize';
import { PartnerStorePersistenceService } from './partner-store-persistence.service';
import {
  assertHealthUnitPatch,
  networkMovlyVertical,
  verticalForUnit,
} from './movly-vertical';
import { GoogleCalendarSyncService } from '../health-calendar/google-calendar-sync.service';
import { HealthAttendanceService } from '../health-calendar/health-attendance.service';
import { assertUnitAccess, filterStoreByUnitIds } from './partnerAccess';
import {
  formatOpenHoursSummary,
  normalizeWeeklySchedule,
} from './weeklySchedule';
import {
  portalPayloadFromStore,
  portalFeeFieldsFromStore,
  type ApiStore,
  type ConnectPlanId,
  type GymUnit,
  type ModalityReservation,
  type ModalitySlotOverride,
  type ModalitySlotTemplate,
  type MovlyVertical,
  type NetworkSocialContacts,
} from './types';
import { AdminService } from './admin.service';
import { HealthConsultationSaleBackfillService } from './health-consultation-sale-backfill.service';
import { currentMonthLabelBr } from './payoutMonth';
import { buildNewUnit, emptyMonthlyPayout, type CreateUnitInput } from './unitFactory';
import { CorporateAccessService } from '../corporate/corporate-access.service';
import { CorporateEmployeesService } from '../corporate/corporate-employees.service';
import { CorporateBenefitPolicyService } from '../corporate/corporate-benefit-policy.service';
import { resolveCorporateConnectPlanQuote } from '../corporate/connect-corporate-pricing';
import { currentMonthKey } from '../corporate/corporate-domain';
import { registerDailyPassPurchase } from './dailyPassSales';
import { PayoutReleaseService } from './payout-release.service';
import { isRemotePhotoUrl, resolveCatalogPhotoUrl, sanitizeUnitPhotosForApi } from './photoUrls';
import { UnitScheduleService } from './unit-schedule.service';
import { UnitCoordinatesService } from './unit-coordinates.service';
import {
  getConnectMemberProfile,
  getConnectMemberProfileByUserId,
  listConnectMemberCheckInsForUser as queryConnectMemberCheckInsForUser,
  reconcileConnectMemberForPlatformUser,
  setConnectPrimaryGym as assignConnectPrimaryGym,
  upsertConnectSubscription,
  validateConnectCheckInAtUnit,
  type ConnectMemberProfile,
} from './connectMember';
import { UsersService } from '../users/users.service';
import { PartnerAccessService } from '../platform-users/partner-access.service';
import { subscribeUnitGymPlan, type SubscribeUnitGymInput } from './unit-gym-subscription';
import {
  ConnectCheckoutService,
  type ConnectSubscriptionCheckoutInput,
  type ConnectSubscriptionCheckoutResult,
} from '../asaas/connect-checkout.service';
import {
  ConnectPlanChangeService,
  type ConnectPlanChangeInput,
  type ConnectPlanChangeResult,
} from '../asaas/connect-plan-change.service';
import {
  ConnectPaymentMethodService,
  type AddConnectPaymentMethodInput,
  type SetDefaultConnectPaymentMethodInput,
} from '../asaas/connect-payment-method.service';
import { getPartnerClientDetail, listPartnerClients } from './partnerClients';
import { statementPayoutsFromStore } from './payoutReleases';
import { ConnectOneTimeCheckoutService } from './connect-one-time-checkout.service';

function scopeFromQuery(scope?: string): UnitScope {
  return scope === 'all' ? 'all' : 'single';
}

function scopedStore(unitIds?: string[], vertical?: MovlyVertical): ApiStore {
  const store = loadStore();
  if (!unitIds?.length) return store;
  return filterStoreByUnitIds(store, unitIds, vertical);
}

@Injectable()
export class PartnerService {
  constructor(
    private readonly modalities: ModalitiesService,
    private readonly unitSchedule: UnitScheduleService,
    private readonly unitCoordinates: UnitCoordinatesService,
    private readonly corporateAccess: CorporateAccessService,
    private readonly corporateEmployees: CorporateEmployeesService,
    private readonly benefitPolicy: CorporateBenefitPolicyService,
    private readonly admin: AdminService,
    private readonly connectCheckout: ConnectCheckoutService,
    private readonly connectPlanChange: ConnectPlanChangeService,
    private readonly connectPaymentMethods: ConnectPaymentMethodService,
    private readonly oneTimeCheckout: ConnectOneTimeCheckoutService,
    private readonly config: ConfigService,
    private readonly users: UsersService,
    @InjectRepository(AccountReceivable)
    private readonly connectReceivables: Repository<AccountReceivable>,
    private readonly partnerStorePersistence: PartnerStorePersistenceService,
    private readonly partnerAccess: PartnerAccessService,
    @Inject(forwardRef(() => GoogleCalendarSyncService))
    private readonly googleCalendarSync: GoogleCalendarSyncService,
    private readonly healthConsultationSaleBackfill: HealthConsultationSaleBackfillService,
    private readonly payoutReleases: PayoutReleaseService,
    @Inject(forwardRef(() => HealthAttendanceService))
    private readonly healthAttendance: HealthAttendanceService,
  ) {}

  /** Saldo de saque (vendas compensadas no Asaas − saques) e vendas a liberar. */
  getWithdrawalBalance(scope?: string, unitIds?: string[], vertical?: MovlyVertical) {
    if (!unitIds?.length) return this.payoutReleases.balance([]);
    const store = scopedStore(unitIds, vertical);
    const ids = scopeFromQuery(scope) === 'all' ? store.units.map((u) => u.id) : [store.activeUnitId];
    return this.payoutReleases.balance(ids.filter(Boolean));
  }

  createWithdrawal(
    body: { amount?: number; payoutMethodId?: string; payoutMethodLabel?: string; note?: string; scope?: string },
    unitIds?: string[],
    vertical?: MovlyVertical,
    requestedByUserId?: string | null,
  ) {
    if (!unitIds?.length) return this.payoutReleases.createWithdrawal([], body, requestedByUserId);
    const store = scopedStore(unitIds, vertical);
    const ids = scopeFromQuery(body.scope) === 'all' ? store.units.map((u) => u.id) : [store.activeUnitId];
    return this.payoutReleases.createWithdrawal(ids.filter(Boolean), body, requestedByUserId);
  }

  private async ensureOperationalStoreReady(): Promise<void> {
    await this.partnerStorePersistence.whenReady();
  }

  private async maybeBackfillHealthConsultationExtrato(
    vertical?: MovlyVertical,
    unitIds?: string[],
  ): Promise<void> {
    await this.ensureOperationalStoreReady();
    const store = loadStore();
    const scopedUnits = unitIds?.length
      ? store.units.filter((u) => unitIds.includes(u.id))
      : store.units;
    const wantsHealth =
      vertical === 'health' ||
      scopedUnits.some((u) => verticalForUnit(store, u) === 'health');
    if (!wantsHealth) return;
    await this.healthConsultationSaleBackfill.run({ createMissingSales: true });
  }

  private resolvePartnerNetworkId(unitIds?: string[]): string {
    if (!unitIds?.length) {
      throw new ForbiddenException('Sem acesso.');
    }
    const store = loadStore();
    const units = store.units.filter((u) => unitIds.includes(u.id));
    if (!units.length) {
      throw new ForbiddenException('Sem unidades vinculadas.');
    }
    const netIds = [...new Set(units.map((u) => u.networkId))];
    if (netIds.length !== 1) {
      throw new BadRequestException(
        netIds.length === 0
          ? 'Não foi possível identificar a rede das suas unidades.'
          : 'Sua conta tem acesso a mais de uma rede. Para alterar os dados de outra rede, peça suporte no painel administrativo.',
      );
    }
    return netIds[0]!;
  }

  getPartnerNetwork(unitIds?: string[]) {
    const networkId = this.resolvePartnerNetworkId(unitIds);
    return this.admin.getNetworkForPartner(networkId, unitIds!);
  }

  patchPartnerNetwork(
    patch: { name?: string; social?: Partial<NetworkSocialContacts> },
    unitIds?: string[],
  ) {
    const networkId = this.resolvePartnerNetworkId(unitIds);
    this.admin.updateNetworkForPartner(networkId, patch, unitIds!);
    return this.admin.getNetworkForPartner(networkId, unitIds!);
  }

  uploadPartnerNetworkLogo(file: Express.Multer.File, unitIds?: string[]) {
    const networkId = this.resolvePartnerNetworkId(unitIds);
    return this.admin.uploadNetworkLogoForPartner(networkId, file, unitIds!);
  }

  getHealth() {
    return { status: 'ok', service: 'connect-api' };
  }

  getTest() {
    return {
      ok: true,
      service: 'connect-api',
      message: 'API no ar',
      docs: '/docs',
      openapi: '/docs/openapi.json',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }

  async getDomain(vertical?: MovlyVertical) {
    const domain = getDomain() as Record<string, unknown>;
    const catalog = vertical === 'health' ? 'health' : 'wellness';
    const maxRadiusKm = getCheckInMaxRadiusKmFromMemory();
    const gymSwitchMinCheckinsAtUnit = getGymSwitchMinCheckinsAtUnitFromMemory();
    const checkInGeo =
      typeof domain.checkInGeo === 'object' && domain.checkInGeo !== null
        ? (domain.checkInGeo as Record<string, unknown>)
        : {};
    return {
      ...pickPublicDomain(domain),
      healthFeePercent: getHealthFeePercentFromMemory(),
      modalityCatalog: await this.modalities.listActiveNames(catalog),
      checkInMaxRadiusKm: maxRadiusKm,
      checkInGeo: { ...checkInGeo, maxRadiusKm },
      gymSwitchMinCheckinsAtUnit,
    };
  }

  async getBootstrap(unitIds?: string[], vertical?: MovlyVertical) {
    await this.maybeBackfillHealthConsultationExtrato(vertical, unitIds);
    const globalFeeDefaults = portalFeeFieldsFromStore({
      ...createEmptyStore(),
      networkId: '',
    });
    if (!unitIds?.length) {
      return {
        ...globalFeeDefaults,
        networkId: '',
        networkName: '',
        activeUnitId: '',
        units: [],
        students: [],
        payoutsByUnit: {},
        payoutHistoryByUnit: {},
        checkInLog: [],
      };
    }
    const scopedIds = scopedStore(unitIds, vertical).units.map((u) => u.id);
    if (scopedIds.length) {
      this.admin.ensureUnitHeroPhotos(scopedIds);
    }
    const store = scopedStore(unitIds, vertical);
    // Extrato do portal: só vendas com data de liberação ou previsão de recebimento.
    const statement = statementPayoutsFromStore(store);
    return {
      ...portalFeeFieldsFromStore(store),
      networkId: store.networkId,
      networkName: store.networkName,
      activeUnitId: store.activeUnitId,
      units: store.units.map(sanitizeUnitPhotosForApi),
      students: store.students,
      payoutsByUnit: statement.payoutsByUnit,
      payoutHistoryByUnit: statement.payoutHistoryByUnit,
      checkInLog: store.checkInLog,
    };
  }

  async getPortal(scope?: string, unitIds?: string[], vertical?: MovlyVertical) {
    await this.maybeBackfillHealthConsultationExtrato(vertical, unitIds);
    const store = scopedStore(unitIds, vertical);
    return portalPayloadFromStore(store, true, scopeFromQuery(scope));
  }

  listClients(scope?: string, unitIds?: string[]) {
    const store = scopedStore(unitIds);
    const unitScope = scopeFromQuery(scope);
    return listPartnerClients(store, store.units.map((u) => u.id), unitScope);
  }

  getClient(holderKey: string, scope?: string, unitIds?: string[]) {
    const store = scopedStore(unitIds);
    const unitScope = scopeFromQuery(scope);
    return getPartnerClientDetail(store, store.units.map((u) => u.id), holderKey, unitScope);
  }

  patchActiveUnit(unitId: string, scope?: string, unitIds?: string[]) {
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const unitScope = scopeFromQuery(scope);
    const store = updateStore((s) => {
      if (s.units.some((u) => u.id === unitId)) {
        s.activeUnitId = unitId;
      }
    });
    const filtered = unitIds?.length ? filterStoreByUnitIds(store, unitIds) : store;
    return portalPayloadFromStore(filtered, true, unitScope);
  }

  assertPartnerUnitAccess(unitId: string, unitIds: string[]) {
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
  }

  async patchUnit(unitId: string, patch: Partial<GymUnit>, scope?: string, unitIds?: string[]) {
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const unitScope = scopeFromQuery(scope);
    const current = loadStore().units.find((u) => u.id === unitId);
    if (!current) throw new NotFoundException('Unidade não encontrada.');

    const {
      heroPhotoDataUrl,
      galleryPhotoDataUrls,
      connectFeePercentOverride: _cfo,
      dailyFeePercentOverride: _dfo,
      ...rest
    } = patch;
    let merged: GymUnit = { ...current, ...rest, id: unitId };
    if (heroPhotoDataUrl !== undefined && isRemotePhotoUrl(heroPhotoDataUrl)) {
      merged.heroPhotoDataUrl = heroPhotoDataUrl;
    }
    if (
      galleryPhotoDataUrls !== undefined &&
      galleryPhotoDataUrls.every((url) => isRemotePhotoUrl(url))
    ) {
      merged.galleryPhotoDataUrls = galleryPhotoDataUrls;
    }
    if (patch.weeklySchedule) {
      merged.weeklySchedule = normalizeWeeklySchedule(patch.weeklySchedule);
      merged.openHours = formatOpenHoursSummary(merged.weeklySchedule);
    }
    if (patch.dailyPassPricingRules !== undefined) {
      merged.dailyPassPricingRules = normalizeDailyPassPricingRules(
        merged,
        patch.dailyPassPricingRules,
      );
      const ruleError = validateDailyPassPricingRules(merged, merged.dailyPassPricingRules);
      if (ruleError) throw new BadRequestException(ruleError);
    }

    merged = await this.unitCoordinates.applyIfNeeded(current, merged);

    if (merged.acafAssociate) {
      const touchedAt = new Date().toISOString();
      merged = {
        ...merged,
        acafAssociate: { ...merged.acafAssociate, partnerTouchedAt: touchedAt },
      };
    }

    const storeBefore = loadStore();
    assertHealthUnitPatch(storeBefore, merged);

    const store = updateStore((s) => {
      const idx = s.units.findIndex((u) => u.id === unitId);
      if (idx < 0) return;
      s.units[idx] = merged;
    });
    const filtered = unitIds?.length ? filterStoreByUnitIds(store, unitIds) : store;
    return portalPayloadFromStore(filtered, true, unitScope);
  }

  async createUnit(body: CreateUnitInput, scope?: string, unitIds?: string[]) {
    if (unitIds?.length) {
      throw new ForbiddenException('Parceiros não podem criar unidades pelo portal.');
    }
    const unitName = body.unitName?.trim() ?? '';
    const neighborhood = body.neighborhood?.trim() ?? '';
    const city = body.city?.trim() ?? '';
    if (!unitName || !neighborhood || !city) {
      throw new BadRequestException('Informe nome, bairro e cidade da unidade.');
    }

    const unitScope = scopeFromQuery(scope);
    const current = loadStore();
    let unit = buildNewUnit(current, {
      ...body,
      unitName,
      neighborhood,
      city,
      networkId: current.networkId,
    });
    unit = await this.unitCoordinates.applyToUnit(unit);

    const store = updateStore((s) => {
      s.units.push(unit);
      s.activeUnitId = unit.id;
      const monthLabel = Object.values(s.payoutsByUnit)[0]?.monthLabel ?? currentMonthLabelBr();
      s.payoutsByUnit[unit.id] = emptyMonthlyPayout(monthLabel);
      s.payoutHistoryByUnit[unit.id] = [s.payoutsByUnit[unit.id]];
    });
    const filtered = unitIds?.length ? filterStoreByUnitIds(store, unitIds) : store;
    return portalPayloadFromStore(filtered, true, unitScope);
  }

  getUnitPublic(unitId: string) {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) {
      throw new NotFoundException('not_found');
    }
    const { heroPhotoDataUrl, galleryPhotoDataUrls, ...rest } = unit;
    return {
      networkId: store.networkId,
      networkName: store.networkName,
      scheduledModalities: getScheduledModalities(unit),
      unit: {
        ...rest,
        hasHeroPhoto: Boolean(heroPhotoDataUrl),
        galleryCount: galleryPhotoDataUrls.length,
      },
    };
  }

  getDailyPassOffers(unitId: string, date: string) {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BadRequestException('Informe date (YYYY-MM-DD).');
    }
    return {
      unitId,
      date,
      offers: expandDailyPassOffers(unit, date),
    };
  }

  async validateCheckIn(
    unitId: string,
    code: string,
    scope?: string,
    unitIds?: string[],
    holderName?: string,
    memberUserId?: string | null,
  ) {
    await this.ensureOperationalStoreReady();
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    // QR de consulta agendada (CONS-…): confirma o atendimento com a janela de check-in da agenda.
    let consultation: Awaited<ReturnType<HealthAttendanceService['confirmByCodeAtUnit']>> = null;
    try {
      consultation = await this.healthAttendance.confirmByCodeAtUnit(unitId, code);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Código recusado.';
      throw new BadRequestException({ ok: false, message });
    }
    if (consultation) {
      const current = loadStore();
      const filtered = unitIds?.length ? filterStoreByUnitIds(current, unitIds) : current;
      return {
        ok: true,
        message: consultation.message,
        entry: {
          id: 'ci-cons-' + consultation.appointmentId,
          unitId,
          code: code.trim().toUpperCase(),
          type: 'daily_pass' as const,
          holderName: consultation.holderName,
          validatedAt: new Date().toISOString(),
          receptionNote: 'health_consultation_check_in',
        },
        portal: portalPayloadFromStore(filtered, true, scopeFromQuery(scope)),
      };
    }
    const store = loadStore();
    const result = validateCheckInCode(store, unitId, code);
    if (!result.ok) {
      throw new BadRequestException({ ok: false, message: result.message });
    }

    const trimmedHolder = holderName?.trim() ?? '';
    const effectiveResult =
      trimmedHolder.length > 0 ? { ...result, holderName: trimmedHolder } : result;

    if (effectiveResult.type === 'connect_member') {
      const nameForPrimary = trimmedHolder || effectiveResult.holderName;
      const primaryBlock = validateConnectCheckInAtUnit(store, nameForPrimary, unitId, {
        userId: memberUserId,
      });
      if (primaryBlock) {
        throw new BadRequestException({ ok: false, message: primaryBlock });
      }
    }

    const duplicate = duplicateCheckInTodayMessage(store, unitId, effectiveResult, code);
    if (duplicate) {
      throw new BadRequestException({ ok: false, message: duplicate });
    }
    const updated = updateStore((s) => {
      applySuccessfulCheckIn(s, unitId, effectiveResult, code);
      syncAssociateRepasseState(s, new Date());
    });
    const log = updated.checkInLog[updated.checkInLog.length - 1];
    const unitScope = scopeFromQuery(scope);
    const filtered = unitIds?.length ? filterStoreByUnitIds(updated, unitIds) : updated;
    return {
      ok: true,
      message: result.message,
      entry: log,
      portal: portalPayloadFromStore(filtered, true, unitScope),
    };
  }

  issueCheckIn(body: {
    code: string;
    unitId: string;
    holderName: string;
    validUntil: string;
    type?: 'daily_pass';
    offerId?: string;
    occurrenceDate?: string;
    companyName?: string;
    companySlug?: string;
    validWindowStart?: string;
    validWindowEnd?: string;
    pricePaid?: number;
    allowedModalities?: string[];
    /** Checkout avulso pago no app (connect-one-time) — vincula a venda à compensação Asaas. */
    oneTimePaymentId?: string;
  }) {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === body.unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    // Consulta saúde: a venda já foi lançada na reserva (POST de agendamento, `sale-hc-*`).
    // O app só emite o código de check-in aqui; registrar de novo duplicaria o extrato e o saque.
    const isHealthBookingCode = (body.offerId ?? '').startsWith('health-');

    const occurrenceDate = body.occurrenceDate ?? new Date().toISOString().slice(0, 10);
    let pricingRuleId: string | null = null;
    let allowedModalities: string[] | undefined;
    let validWindowStart: string | undefined;
    let validWindowEnd: string | undefined;
    let pricePaid: number | undefined;

    if (body.validWindowStart && body.validWindowEnd) {
      validWindowStart = body.validWindowStart;
      validWindowEnd = body.validWindowEnd;
      if (body.pricePaid != null) pricePaid = body.pricePaid;
      if (body.allowedModalities?.length) allowedModalities = body.allowedModalities;
    } else if (body.offerId) {
      const offer = resolveDailyPassOffer(unit, body.offerId, occurrenceDate);
      if (!offer) {
        throw new BadRequestException('Oferta de diária inválida para esta data.');
      }
      pricingRuleId = offer.pricingRuleId ?? null;
      allowedModalities = offer.modalities;
      pricePaid = offer.price;
      if (offer.kind === 'window' && offer.startTime && offer.endTime) {
        validWindowStart = offer.startTime;
        validWindowEnd = offer.endTime;
      }
    }

    updateStore((s) => {
      s.issuedCodes = s.issuedCodes.filter((x) => x.code !== body.code);
      s.issuedCodes.push({
        code: body.code.toUpperCase(),
        type: body.type ?? 'daily_pass',
        unitId: body.unitId,
        holderName: body.holderName,
        validUntil: body.validUntil,
        pricingRuleId,
        allowedModalities,
        validWindowStart,
        validWindowEnd,
        pricePaid,
        occurrenceDate,
        ...(isHealthBookingCode && body.offerId!.slice('health-'.length).trim()
          ? { appointmentId: body.offerId!.slice('health-'.length).trim() }
          : {}),
      });

      if (!isHealthBookingCode) {
        registerDailyPassPurchase(s, {
          unitId: body.unitId,
          holderName: body.holderName,
          code: body.code,
          pricePaid: pricePaid ?? unit.dailyPassPrice,
          occurrenceDate,
          companyName: body.companyName,
          companySlug: body.companySlug,
          connectOneTimePaymentId: body.oneTimePaymentId,
        });
      }
    });
    const oneTimePaymentId = body.oneTimePaymentId?.trim();
    if (oneTimePaymentId && !isHealthBookingCode) {
      void this.payoutReleases.refreshForConnectPayment(oneTimePaymentId).catch(() => undefined);
    }
    return { ok: true, issued: body.code, pricePaid: pricePaid ?? unit.dailyPassPrice };
  }

  async requestGeoCheckIn(body: {
    unitId: string;
    code: string;
    holderName: string;
    latitude: number;
    longitude: number;
    memberUserId?: string | null;
  }) {
    await this.ensureOperationalStoreReady();
    const unitId = body.unitId?.trim();
    const code = body.code?.trim() ?? '';
    const holderName = body.holderName?.trim() ?? '';
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    const memberUserId = body.memberUserId?.trim() ?? '';

    if (!unitId || !code) {
      throw new BadRequestException('Informe unidade e código de check-in.');
    }
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      throw new BadRequestException('Localização inválida. Ative o GPS no celular.');
    }

    const platformUser = memberUserId ? await this.users.findById(memberUserId) : null;

    let message = '';
    let failed = '';
    let status: 'pending_partner' | 'confirmed' | undefined;
    let pendingId: string | undefined;

    const store = updateStore((s) => {
      if (platformUser?.active) {
        reconcileConnectMemberForPlatformUser(s, {
          id: platformUser.id,
          name: platformUser.name,
          email: platformUser.email,
          cpf: platformUser.cpf,
        });
      }
      const result = processGeoCheckInRequest(s, unitId, code, holderName, latitude, longitude, {
        memberUserId: memberUserId || null,
      });
      if (!result.ok) {
        failed = result.message;
        return;
      }
      message = result.message;
      status = result.status;
      pendingId = result.pendingId;
      if (result.status === 'pending_partner' && pendingId) {
        const unit = s.units.find((u) => u.id === unitId);
        if (unit?.autoApproveCheckIn !== false) {
          const out = approvePendingCheckIn(s, pendingId, unitId);
          if (!out.ok) {
            failed = out.message;
            return;
          }
          message = out.message;
          status = 'confirmed';
        }
        syncAssociateRepasseState(s, new Date());
      }
    });

    if (failed || !status) {
      throw new BadRequestException({
        ok: false,
        message: failed || 'Não foi possível registrar o check-in.',
      });
    }

    return {
      ok: true,
      message,
      status,
      pendingId,
      portal: portalPayloadFromStore(store, true, 'single'),
    };
  }

  getPendingCheckIns(unitId: string, scope?: string, unitIds?: string[]) {
    if (!unitId) {
      throw new BadRequestException('Informe a unidade.');
    }
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const store = loadStore();
    return {
      pending: pendingForUnit(store, unitId),
      approvedCount: 0,
    };
  }

  async approvePending(pendingId: string, unitId: string, scope?: string, unitIds?: string[]) {
    await this.ensureOperationalStoreReady();
    if (!unitId) {
      throw new BadRequestException('Informe a unidade.');
    }
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    let message = '';
    let failed = '';
    const store = updateStore((s) => {
      const result = approvePendingCheckIn(s, pendingId, unitId);
      if (!result.ok) {
        failed = result.message;
        return;
      }
      message = result.message;
      syncAssociateRepasseState(s, new Date());
    });
    if (failed) {
      throw new BadRequestException({ ok: false, message: failed });
    }
    const unitScope = scopeFromQuery(scope);
    const filtered = unitIds?.length ? filterStoreByUnitIds(store, unitIds) : store;
    return {
      ok: true,
      message,
      portal: portalPayloadFromStore(filtered, true, unitScope),
    };
  }

  dismissPending(pendingId: string, unitId: string, scope?: string, unitIds?: string[]) {
    if (!unitId) {
      throw new BadRequestException('Informe a unidade.');
    }
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const store = updateStore((s) => {
      dismissPendingCheckIn(s, pendingId, unitId);
    });
    const unitScope = scopeFromQuery(scope);
    const filtered = unitIds?.length ? filterStoreByUnitIds(store, unitIds) : store;
    return {
      ok: true,
      portal: portalPayloadFromStore(filtered, true, unitScope),
      pending: pendingForUnit(store, unitId),
    };
  }

  getConnectMember(holderName: string): ConnectMemberProfile | null {
    return getConnectMemberProfile(holderName);
  }

  async getConnectMemberForUser(userId: string): Promise<ConnectMemberProfile | null> {
    const id = userId.trim();
    if (!id) return null;
    const user = await this.users.findById(id);
    if (user?.active) {
      updateStore((s) => {
        reconcileConnectMemberForPlatformUser(s, {
          id: user.id,
          name: user.name,
          email: user.email,
          cpf: user.cpf,
        });
      });
    }
    return getConnectMemberProfileByUserId(id);
  }

  getConnectMemberByUserId(userId: string): ConnectMemberProfile | null {
    return getConnectMemberProfileByUserId(userId);
  }

  listConnectMemberCheckInsForUser(
    userId: string,
    options?: { limit?: number; offset?: number },
  ) {
    return queryConnectMemberCheckInsForUser(userId, options);
  }

  listActiveDailyPasses(holderName: string) {
    const key = normalizeHolderKey(holderName);
    if (!key) return [];
    const nowIso = new Date().toISOString();
    const store = loadStore();
    return store.issuedCodes
      .filter(
        (code) =>
          code.type === 'daily_pass' &&
          normalizeHolderKey(code.holderName) === key &&
          code.validUntil >= nowIso,
      )
      .map((code) => ({
        code: code.code,
        unitId: code.unitId,
        holderName: code.holderName,
        validUntil: code.validUntil,
        pricePaid: code.pricePaid,
        allowedModalities: code.allowedModalities ?? [],
        validWindowStart: code.validWindowStart,
        validWindowEnd: code.validWindowEnd,
        occurrenceDate: code.occurrenceDate,
      }));
  }

  registerConnectSubscription(body: {
    holderName: string;
    connectPlanId: ConnectPlanId;
    active?: boolean;
    companyName?: string;
  }): ConnectMemberProfile {
    try {
      return upsertConnectSubscription(body);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Falha ao registrar assinatura.');
    }
  }

  checkoutConnectSubscription(
    body: ConnectSubscriptionCheckoutInput,
  ): Promise<ConnectSubscriptionCheckoutResult> {
    return this.connectCheckout.checkout(body);
  }

  startConnectOneTimePix(userId: string, amount: number) {
    return this.oneTimeCheckout.startPixSession(userId, amount);
  }

  confirmConnectOneTimePix(userId: string, paymentId: string, amount: number) {
    return this.oneTimeCheckout.confirmPixPayment(userId, paymentId, amount);
  }

  pollConnectOneTimePix(userId: string, paymentId: string, amount: number) {
    return this.oneTimeCheckout.pollPixPayment(userId, paymentId, amount);
  }

  chargeConnectOneTimeCard(
    userId: string,
    amount: number,
    input: import('./connect-one-time-checkout.service').OneTimeCardChargeInput,
  ) {
    return this.oneTimeCheckout.chargeCard(userId, amount, input);
  }

  addConnectPaymentMethod(body: AddConnectPaymentMethodInput) {
    return this.connectPaymentMethods.addPaymentMethod(body);
  }

  setDefaultConnectPaymentMethod(body: SetDefaultConnectPaymentMethodInput) {
    return this.connectPaymentMethods.setDefaultPaymentMethod(body);
  }

  removeConnectPaymentMethod(body: {
    holderName: string;
    paymentMethodId: string;
    platformUserId?: string;
  }) {
    return this.connectPaymentMethods.removePaymentMethod(
      body.holderName,
      body.paymentMethodId,
      body.platformUserId,
    );
  }

  listConnectBillingStatement(holderName: string) {
    return this.connectCheckout.listMemberBillingStatement(holderName);
  }

  listConnectBillingStatementForUser(userId: string) {
    return this.connectCheckout.listBillingStatementForPlatformUser(userId);
  }

  /**
   * MVP cartão adiantado: lista recebíveis da assinatura dos titulares com academia principal nas unidades do parceiro.
   */
  async getConnectAdvanceFinancePreview(unitIds: string[]) {
    if (!unitIds?.length) {
      throw new ForbiddenException('Sem acesso.');
    }
    const enabled = this.isPartnerAdvanceFinanceEnabled();
    const scopedUnits = new Set(unitIds);
    const store = loadStore();
    const holderKeys = [
      ...new Set(
        (store.connectMembers ?? [])
          .filter((m) => m.active && m.primaryUnitId && scopedUnits.has(m.primaryUnitId))
          .map((m) => m.holderKey),
      ),
    ];

    if (!enabled || holderKeys.length === 0) {
      return {
        enabled,
        feature: 'connect_advance' as const,
        items: [] as Array<{
          id: string;
          description: string;
          amount: string;
          dueDate: string;
          expectedSettledAt: string | null;
          status: string;
          category: string | null;
          asaasPaymentId: string | null;
          holderKey: string | null;
        }>,
      };
    }

    const rows = await this.connectReceivables.find({
      where: [
        {
          connectHolderKey: In(holderKeys),
          category: In([CONNECT_RECEIVABLE_CATEGORY_SUBSCRIPTION, CONNECT_RECEIVABLE_CATEGORY_UPGRADE]),
        },
        {
          payerRefId: In(holderKeys),
          category: In([CONNECT_RECEIVABLE_CATEGORY_SUBSCRIPTION, CONNECT_RECEIVABLE_CATEGORY_UPGRADE]),
        },
      ],
      order: { dueDate: 'DESC', createdAt: 'DESC' },
      take: 50,
    });

    return {
      enabled,
      feature: 'connect_advance' as const,
      items: rows.map((row) => ({
        id: row.id,
        description: row.description,
        amount: row.amount,
        dueDate: row.dueDate,
        expectedSettledAt: row.expectedSettledAt,
        status: row.status,
        category: row.category,
        asaasPaymentId: row.asaasPaymentId,
        holderKey: row.connectHolderKey ?? row.payerRefId,
      })),
    };
  }

  private isPartnerAdvanceFinanceEnabled(): boolean {
    const raw = this.config.get<string>('CONNECT_FINANCE_PARTNER_ADVANCE_ENABLED')?.trim().toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes';
  }

  changeConnectSubscriptionPlan(body: ConnectPlanChangeInput): Promise<ConnectPlanChangeResult> {
    return this.connectPlanChange.changePlan(body);
  }

  setConnectPrimaryGym(holderName: string, unitId: string): ConnectMemberProfile {
    try {
      return assignConnectPrimaryGym(holderName, unitId);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Não foi possível definir a academia principal.');
    }
  }

  subscribeUnitGym(body: SubscribeUnitGymInput): ConnectMemberProfile {
    try {
      return subscribeUnitGymPlan(body);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Não foi possível assinar na unidade.');
    }
  }

  getSharedDomainJson() {
    const raw = readFileSync(join(process.cwd(), 'shared', 'connect_domain.json'), 'utf-8');
    const domain = JSON.parse(raw) as Record<string, unknown>;
    const maxRadiusKm = getCheckInMaxRadiusKmFromMemory();
    const checkInGeo =
      typeof domain.checkInGeo === 'object' && domain.checkInGeo !== null
        ? (domain.checkInGeo as Record<string, unknown>)
        : {};
    domain.checkInGeo = { ...checkInGeo, maxRadiusKm };
    return `${JSON.stringify(pickPublicDomain(domain))}\n`;
  }

  async getModalitySlots(unitId: string, unitIds?: string[]) {
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    const schedule = await this.unitSchedule.getSchedule(unitId, unit);
    const unitWithSchedule = this.unitSchedule.attachToUnit(unit, schedule);
    return {
      ...schedule,
      scheduledModalities: getScheduledModalities(unitWithSchedule),
    };
  }

  async putModalitySlots(
    unitId: string,
    body: { templates: ModalitySlotTemplate[]; instructors?: string[] },
    unitIds?: string[],
  ) {
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');

    const current = await this.unitSchedule.getSchedule(unitId, unit);
    const currentIds = new Set(current.templates.map((t) => t.id));
    const nextIds = new Set(body.templates.map((t) => t.id));
    for (const removedId of currentIds) {
      if (!nextIds.has(removedId) && templateHasFutureReservations(store, unitId, removedId)) {
        throw new BadRequestException(
          'Não é possível remover faixa com reservas futuras confirmadas.',
        );
      }
    }

    const saved = await this.unitSchedule.saveTemplates(unit, body.templates, body.instructors);
    const unitWithSchedule = this.unitSchedule.attachToUnit(unit, saved);
    return {
      ...saved,
      scheduledModalities: getScheduledModalities(unitWithSchedule),
    };
  }

  async putModalitySlotOverrides(
    unitId: string,
    body: {
      overrides: ModalitySlotOverride[];
      googleSyncSlot?: {
        occurrenceDate: string;
        slotTemplateId?: string;
        overrideId?: string;
        occurrenceKey?: string;
        removeFromGoogle?: boolean;
      };
    },
    unitIds?: string[],
    platformUserId?: string,
  ) {
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    const scheduleBeforeSave = await this.unitSchedule.getSchedule(unitId, unit);
    let googleSyncOccurrenceKey = body.googleSyncSlot?.occurrenceKey?.trim();
    const syncOverrideId = body.googleSyncSlot?.overrideId?.trim();
    if (!googleSyncOccurrenceKey && syncOverrideId) {
      const removedOverrides = scheduleBeforeSave.overrides.filter(
        (o) => !body.overrides.some((n) => n.id === o.id),
      );
      const prev =
        removedOverrides.find((o) => o.id === syncOverrideId) ??
        scheduleBeforeSave.overrides.find((o) => o.id === syncOverrideId);
      if (prev) {
        googleSyncOccurrenceKey = buildOccurrenceKey({
          occurrenceDate: prev.date,
          startTime: prev.startTime,
          endTime: prev.endTime,
          modality: prev.modality,
          slotTemplateId: prev.slotTemplateId,
          overrideId: prev.id,
        });
      }
    }
    const saved = await this.unitSchedule.saveOverrides(unit, body.overrides);
    const unitWithSchedule = this.unitSchedule.attachToUnit(unit, saved);
    let googleCalendarSynced: boolean | undefined;
    let googleSyncError: string | undefined;
    if (body.googleSyncSlot && platformUserId?.trim()) {
      const network = store.networks.find((n) => n.id === unit.networkId);
      if (network && networkMovlyVertical(network) === 'health') {
        const result = await this.googleCalendarSync.syncAvailabilitySlotOnGoogle(
          platformUserId.trim(),
          unitId,
          body.googleSyncSlot.occurrenceDate,
          {
            slotTemplateId: body.googleSyncSlot.slotTemplateId,
            overrideId: body.googleSyncSlot.overrideId,
            occurrenceKey: googleSyncOccurrenceKey,
            removeFromGoogle: body.googleSyncSlot.removeFromGoogle === true,
          },
        );
        googleCalendarSynced = result.googleSynced;
        if (!result.googleSynced) {
          googleSyncError = result.errorMessage;
        }
      }
    }
    return {
      ...saved,
      scheduledModalities: getScheduledModalities(unitWithSchedule),
      googleCalendarSynced,
      googleSyncError,
    };
  }

  async syncModalitySlotOnGoogle(
    unitId: string,
    body: { occurrenceDate: string; slotTemplateId: string },
    unitIds: string[] | undefined,
    platformUserId: string,
  ) {
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    const network = store.networks.find((n) => n.id === unit.networkId);
    if (!network || networkMovlyVertical(network) !== 'health') {
      throw new BadRequestException('Sincronização de slot com Google só na vertical saúde.');
    }
    const date = body.occurrenceDate?.trim();
    const slotTemplateId = body.slotTemplateId?.trim();
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BadRequestException('occurrenceDate (YYYY-MM-DD) é obrigatório.');
    }
    if (!slotTemplateId) throw new BadRequestException('slotTemplateId é obrigatório.');
    return this.googleCalendarSync.syncAvailabilitySlotOnGoogle(
      platformUserId,
      unitId,
      date,
      { slotTemplateId },
    );
  }

  getModalityReservations(
    unitId: string,
    query: { date?: string; from?: string; to?: string },
    unitIds?: string[],
  ) {
    if (unitIds?.length) assertUnitAccess(unitId, unitIds);
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    if (query.from && query.to) {
      return {
        from: query.from,
        to: query.to,
        reservations: reservationsForUnitRange(store, unitId, query.from, query.to),
      };
    }
    if (query.date) {
      return {
        date: query.date,
        reservations: reservationsForUnitDate(store, unitId, query.date),
      };
    }
    throw new BadRequestException('Informe date ou from e to (YYYY-MM-DD).');
  }

  async getModalityAvailability(
    unitId: string,
    from: string,
    to: string,
    modality?: string,
  ) {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    if (!from || !to) throw new BadRequestException('Informe from e to (YYYY-MM-DD).');
    const unitWithSchedule = await this.unitSchedule.unitWithSchedule(unit);
    return {
      unitId,
      from,
      to,
      scheduledModalities: getScheduledModalities(unitWithSchedule),
      slots: getAvailability(store, unitWithSchedule, from, to, modality),
    };
  }

  async postModalityReservation(body: {
    unitId: string;
    occurrenceDate: string;
    slotTemplateId?: string;
    overrideId?: string;
    holderName: string;
    holderUserId?: string;
  }): Promise<ModalityReservation> {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === body.unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    const unitWithSchedule = await this.unitSchedule.unitWithSchedule(unit);
    try {
      const updated = updateStore((s) => {
        const idx = s.units.findIndex((u) => u.id === body.unitId);
        if (idx >= 0) {
          s.units[idx] = this.unitSchedule.attachToUnit(s.units[idx]!, {
            templates: unitWithSchedule.modalitySlotTemplates ?? [],
            overrides: unitWithSchedule.modalitySlotOverrides ?? [],
            instructors: unitWithSchedule.instructors ?? [],
          });
        }
        createReservation(s, body);
      });
      return updated.modalityReservations!.slice(-1)[0]!;
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Não foi possível reservar.');
    }
  }

  deleteModalityReservation(reservationId: string) {
    try {
      updateStore((s) => {
        cancelReservation(s, reservationId);
      });
      return { ok: true };
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Não foi possível cancelar.');
    }
  }

  listModalityReservations(holderName?: string) {
    const store = loadStore();
    return {
      reservations: holderName ? reservationsForHolder(store, holderName) : [],
    };
  }

  async listConnectPlanQuotesForEnrollment(rawCode: string) {
    const trimmed = rawCode.trim();
    if (!trimmed) {
      throw new BadRequestException('Informe o código de adesão.');
    }
    const company = await this.corporateAccess.findActiveByEnrollmentCode(trimmed);
    if (!company) {
      throw new BadRequestException('Código inválido ou expirado. Verifique com o RH da sua empresa.');
    }
    const subsidy = await this.benefitPolicy.resolveAmountForMonth(company.id, currentMonthKey());
    const domain = getDomain() as {
      connectPlans?: Array<{ id: string; name?: string; pricePerMonth?: number }>;
    };
    const plans =
      domain.connectPlans?.map((plan) => {
        const quote = resolveCorporateConnectPlanQuote(plan.id as ConnectPlanId, subsidy);
        return {
          id: quote.planId,
          name: quote.planName,
          catalogPrice: quote.catalogPrice,
          companySubsidy: quote.subsidyAmount,
          employeeCharge: quote.employeeCharge,
        };
      }) ?? [];
    return {
      companyId: company.id,
      companyName: company.tradeName,
      subsidyPerEmployee: subsidy,
      plans,
    };
  }

  async validateConnectEnrollmentCode(rawCode: string, rawCpf?: string) {
    const trimmed = rawCode.trim();
    if (!trimmed) {
      throw new BadRequestException('Informe o código de adesão.');
    }
    const cpf = rawCpf?.trim() ?? '';
    if (!cpf) {
      throw new BadRequestException('Informe o CPF cadastrado pelo RH da sua empresa.');
    }
    const company = await this.corporateAccess.findActiveByEnrollmentCode(trimmed);
    if (!company) {
      throw new BadRequestException('Código inválido ou expirado. Verifique com o RH da sua empresa.');
    }
    const { collaboratorName, email } = await this.corporateEmployees.verifyAppEnrollmentActivation(
      company.id,
      cpf,
    );
    const policy = await this.benefitPolicy.getPolicySummary(company.id);
    return {
      companyId: company.id,
      companyName: company.tradeName,
      code: company.enrollmentCode!,
      collaboratorName,
      collaboratorEmail: email,
      benefitPerEmployee: policy.currentAmount,
      benefitBounds: policy.bounds,
      hint: 'Código e CPF confirmados com o cadastro do RH.',
    };
  }

  private async catalogAccessibleNetworkIds(store: ApiStore): Promise<Set<string>> {
    const catalogUnits = this.unitsForCatalog(store);
    return this.partnerAccess.networkIdsWithPartnerAccessFromUnits(
      catalogUnits.map((u) => ({ id: u.id, networkId: u.networkId })),
    );
  }

  private assertUnitVisibleInCatalog(unit: GymUnit, allowedNetworkIds: Set<string>): void {
    if (!allowedNetworkIds.has(unit.networkId)) {
      throw new NotFoundException('Unidade não encontrada.');
    }
  }

  async getCatalogCities(filters?: { vertical?: MovlyVertical }) {
    const store = loadStore();
    const allowedNetworkIds = await this.catalogAccessibleNetworkIds(store);
    const cities = new Set<string>();
    for (const unit of this.filterUnitsForCatalogVertical(
      store,
      this.unitsForCatalog(store),
      filters?.vertical,
    )) {
      if (!allowedNetworkIds.has(unit.networkId)) continue;
      const city = unit.city.split('/')[0].trim();
      if (city) cities.add(city);
    }
    return { cities: [...cities].sort((a, b) => a.localeCompare(b, 'pt-BR')) };
  }

  async getCatalog(filters?: { city?: string; q?: string; vertical?: MovlyVertical }) {
    const store = loadStore();
    const allowedNetworkIds = await this.catalogAccessibleNetworkIds(store);
    const networkMap = new Map(store.networks.map((n) => [n.id, n]));
    const cityNeedle = filters?.city?.trim().toLowerCase();
    const q = filters?.q?.trim().toLowerCase();

    let units = this.filterUnitsForCatalogVertical(
      store,
      this.unitsForCatalog(store),
      filters?.vertical,
    ).filter((u) => allowedNetworkIds.has(u.networkId));
    if (cityNeedle) {
      units = units.filter((u) => u.city.toLowerCase().includes(cityNeedle));
    }
    if (q) {
      units = units.filter((u) => {
        const network = networkMap.get(u.networkId);
        const haystack = [
          u.unitName,
          u.neighborhood,
          u.city,
          u.description,
          network?.name ?? '',
          ...u.modalities,
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      });
    }

    const unitRows = units.map((unit) => this.toCatalogUnitDto(unit, networkMap.get(unit.networkId)));
    const networks = store.networks
      .filter((network) => allowedNetworkIds.has(network.id))
      .map((network) => ({
        id: network.id,
        name: network.name,
        logoUrl: network.logoUrl ?? null,
        movlyVertical: networkMovlyVertical(network),
        unitCount: units.filter((u) => u.networkId === network.id).length,
        social: catalogNetworkSocial(network.social),
      }))
      .filter((network) => network.unitCount > 0);

    return { networks, units: unitRows };
  }

  async getCatalogUnit(unitId: string, vertical?: MovlyVertical) {
    const store = loadStore();
    const allowedNetworkIds = await this.catalogAccessibleNetworkIds(store);
    const unit = this.unitsForCatalog(store).find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    this.assertUnitVisibleInCatalog(unit, allowedNetworkIds);
    this.assertCatalogVertical(unit, store, vertical);
    const network = store.networks.find((n) => n.id === unit.networkId);
    return this.toCatalogUnitDto(unit, network, true);
  }

  async streamUnitHeroPhoto(unitId: string, res: Response) {
    const store = loadStore();
    const allowedNetworkIds = await this.catalogAccessibleNetworkIds(store);
    const unit = this.unitsForCatalog(store).find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    this.assertUnitVisibleInCatalog(unit, allowedNetworkIds);
    const photoRef = unit.heroPhotoDataUrl?.trim() || unit.galleryPhotoDataUrls[0] || null;
    if (!photoRef) throw new NotFoundException('Foto não encontrada.');
    if (isRemotePhotoUrl(photoRef)) {
      res.redirect(photoRef);
      return;
    }
    this.streamDataUrl(photoRef, res);
  }

  async streamUnitGalleryPhoto(unitId: string, index: number, res: Response) {
    const store = loadStore();
    const allowedNetworkIds = await this.catalogAccessibleNetworkIds(store);
    const unit = this.unitsForCatalog(store).find((u) => u.id === unitId);
    if (!unit) throw new NotFoundException('Unidade não encontrada.');
    this.assertUnitVisibleInCatalog(unit, allowedNetworkIds);
    const photoRef = unit.galleryPhotoDataUrls[index];
    if (!photoRef) throw new NotFoundException('Foto não encontrada.');
    if (isRemotePhotoUrl(photoRef)) {
      res.redirect(photoRef);
      return;
    }
    this.streamDataUrl(photoRef, res);
  }

  private filterUnitsForCatalogVertical(
    store: ApiStore,
    units: GymUnit[],
    vertical?: MovlyVertical,
  ): GymUnit[] {
    if (!vertical) return units;
    return units.filter((u) => verticalForUnit(store, u) === vertical);
  }

  private assertCatalogVertical(
    unit: GymUnit,
    store: ApiStore,
    vertical?: MovlyVertical,
  ): void {
    if (!vertical) return;
    if (verticalForUnit(store, unit) !== vertical) {
      throw new NotFoundException('Unidade não encontrada.');
    }
  }

  /** Unidades de redes cadastradas no admin (sem órfãs de teste). */
  private unitsForCatalog(store: { networks: { id: string }[]; units: GymUnit[] }): GymUnit[] {
    const networkIds = new Set(store.networks.map((n) => n.id));
    return store.units.filter((u) => {
      if (!networkIds.has(u.networkId)) return false;
      if (u.acafAssociate?.listed === false) return false;
      return true;
    });
  }

  private toCatalogUnitDto(
    unit: GymUnit,
    network?: { id: string; name: string; logoUrl?: string | null; social?: NetworkSocialContacts },
    includeDescription = false,
  ) {
    const { heroPhotoDataUrl, galleryPhotoDataUrls } = unit;
    const effectiveHero = heroPhotoDataUrl?.trim() || galleryPhotoDataUrls[0]?.trim() || null;
    const scheduledModalities = getScheduledModalities(unit);
    const galleryPhotoUrls = galleryPhotoDataUrls
      .map((url, index) =>
        resolveCatalogPhotoUrl(url, `/api/catalog/units/${unit.id}/gallery/${index}`),
      )
      .filter((url): url is string => Boolean(url));

    return {
      id: unit.id,
      networkId: unit.networkId,
      networkName: network?.name ?? unit.networkId,
      networkLogoUrl: network?.logoUrl ?? null,
      movlyVertical: network ? networkMovlyVertical(network) : ('fitness' as const),
      networkSocial: catalogNetworkSocial(network?.social),
      name: unit.unitName,
      unitName: unit.unitName,
      neighborhood: unit.neighborhood,
      city: unit.city,
      state: unit.state?.trim() ?? '',
      zip: unit.zip?.trim() ?? '',
      address: unit.address?.trim() ?? '',
      number: unit.number?.trim() ?? '',
      complement: unit.complement?.trim() ?? '',
      openHours: unit.openHours,
      weeklySchedule: unit.weeklySchedule
        ? normalizeWeeklySchedule(unit.weeklySchedule)
        : undefined,
      description: includeDescription ? unit.description?.trim() ?? '' : unit.description?.trim() ?? '',
      modalities: unit.modalities,
      dailyPassPrice: unit.dailyPassPrice,
      dailyPassActive: unit.dailyPassActive,
      dailyPassModalities: unit.dailyPassModalities,
      planSpecs: unit.planSpecs.filter((spec) => spec.enabled),
      latitude: unit.latitude,
      longitude: unit.longitude,
      scheduledModalities,
      hasHeroPhoto: Boolean(effectiveHero),
      heroPhotoUrl: resolveCatalogPhotoUrl(
        effectiveHero,
        `/api/catalog/units/${unit.id}/hero`,
      ),
      galleryPhotoUrls,
    };
  }

  private streamDataUrl(dataUrl: string, res: Response) {
    const match = /^data:([^;]+);base64,([\s\S]+)$/u.exec(dataUrl);
    if (!match) throw new BadRequestException('Formato de imagem inválido.');
    const buffer = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    res.setHeader('Content-Type', match[1]);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buffer);
  }
}

function catalogNetworkSocial(social?: NetworkSocialContacts): NetworkSocialContacts | null {
  if (!social) return null;
  const normalized: NetworkSocialContacts = {
    website: social.website?.trim() ?? '',
    instagram: social.instagram?.trim() ?? '',
    facebook: social.facebook?.trim() ?? '',
    whatsapp: social.whatsapp?.trim() ?? '',
    tiktok: social.tiktok?.trim() ?? '',
    youtube: social.youtube?.trim() ?? '',
    linkedin: social.linkedin?.trim() ?? '',
  };
  const hasAny = Object.values(normalized).some((value) => value.length > 0);
  return hasAny ? normalized : null;
}
