import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { CashEntryStatus } from '../finance/cash-entry.types';
import { CommercialLead } from '../commercial/commercial-lead.entity';
import { AccountPayable } from '../finance/account-payable.entity';
import { AccountReceivable } from '../finance/account-receivable.entity';
import { Supplier } from '../finance/supplier.entity';
import { NextcloudService } from '../storage/nextcloud.service';
import { PartnerAccessService } from '../platform-users/partner-access.service';
import { UsersService } from '../users/users.service';
import { ModalitiesService } from '../modalities/modalities.service';
import { CorporateAccessService } from '../corporate/corporate-access.service';
import { CorporateCompaniesService } from '../corporate/corporate-companies.service';
import { CorporateEmployeesService } from '../corporate/corporate-employees.service';
import { CorporateMonthlyStatementsService } from '../corporate/corporate-monthly-statements.service';
import { CorporateInvoiceCheckoutService } from '../corporate/corporate-invoice-checkout.service';
import { PayerMembershipFeeStatementService } from '../finance/payer-membership-fee-statement.service';
import type { Company, CompanyStatus } from '../corporate/company.entity';
import { buildCompanyDeletionMeta } from '../corporate/company-deletion';
import { CompanyInvoice } from '../corporate/company-invoice.entity';
import { CompanyPaymentMethod } from '../corporate/company-payment-method.entity';
import { CompanyBenefitSchedule } from '../corporate/company-benefit-schedule.entity';
import { CorporateManagerOnboardingInvite } from '../corporate-auth/corporate-manager-onboarding-invite.entity';
import { CorporateManagerOnboardingCnpjChallenge } from '../corporate-auth/corporate-manager-onboarding-cnpj-challenge.entity';
import { CorporateTermsAcceptance } from '../partner-legal/corporate-terms-acceptance.entity';
import {
  normalizeCheckInMaxRadiusKmInput,
  normalizeGymSwitchMinCheckinsAtUnitInput,
  normalizeEvolutionBaseUrl,
  SYSTEM_SETTING_KEYS,
  SystemSettingsService,
} from '../system-settings/system-settings.service';
import { EvolutionInstance } from '../evolution/evolution-instance.entity';
import { ClinicProfessionalLink } from '../health-partner/clinic-professional-link.entity';
import { ClinicManagerAccess } from '../health-partner/clinic-manager-access.entity';
import { HealthProfessional } from '../health-partner/health-professional.entity';
import { assertHealthUnitPatch, networkMovlyVertical, verticalForUnit } from './movly-vertical';
import { getDomain, loadStore, saveDomain, updateStore, updateStoreIf } from './store';
import { normalizeNetworkPartnerContacts } from './network-partner-contacts.util';
import type { NetworkPartnerContactEntry } from './types';
import type {
  AcafAssociateMeta,
  AdminNetwork,
  ApiStore,
  GymUnit,
  NetworkSocialContacts,
} from './types';
import { emptyNetworkSocialContacts } from './types';
import {
  buildPayingLivesMonthlyHistory,
  countCheckInPayingHoldersThisMonth,
  diagnoseAssociatePayingLives,
  previousAssociatePayingLivesMonthPrefix,
} from './associatePayingLives';
import {
  formatOpenHoursSummary,
  normalizeWeeklySchedule,
  type UnitWeeklySchedule,
} from './weeklySchedule';
import { AssociationsService } from '../associations/associations.service';
import {
  clampPlatformFeePercent,
  domainConnectFeePercent,
  domainDailyFeePercent,
  domainHealthFeePercent,
} from './platformFeePolicy';
import { recomputeConnectPayouts } from './connectPayout';
import { recalcDailyPassNetForOpenPayout } from './dailyPassSales';
import {
  ACAF_REPASSE_TIERS,
  formatAcafLivesBand,
  resolveAcafRepasseTier,
} from './acafRepassePolicy';
import {
  DAYS_TO_IMPROVE_REPASSE,
  DAYS_TO_REDUCE_REPASSE,
  MAX_NET_CHURN_PERCENT_MONTHLY,
  getAssociateRepasseOverview,
  maxPayingLivesInCalendarMonth,
  normalizeAssociateRepasseSnapshots,
  syncAssociateRepasseState,
} from './associateRepasseHysteresis';
import { currentMonthLabelBr } from './payoutMonth';
import { buildNewUnit, emptyMonthlyPayout } from './unitFactory';
import {
  ensureUnitHeroFromGallery,
  isRemotePhotoUrl,
  normalizeNextcloudPublicUrl,
  withAdminUnitPhotos,
} from './photoUrls';
import { UnitCoordinatesService } from './unit-coordinates.service';
import {
  ADMIN_MANUAL_ASSOCIATE_SOURCE,
  isAdminManualAssociateMeta,
  isImportedAssociateMeta,
} from './associate-meta';
import {
  isValidCnpj,
  isValidMobilePhone,
  normalizeCnpj,
  normalizeCpf,
  normalizeMobilePhone,
} from '../users/person.utils';
import { cancelCheckInEntry, listCheckInsForUnit, normalizeHolderKey } from './checkIn';
import { findConnectMemberForPlatformUser } from './connectMember';
import {
  getPartnerClientDetail,
  type PartnerClientDetail,
} from './partnerClients';
import { listUnitPrimaryMemberRows } from './unit-primary-members';
import { PartnerOnboardingService } from '../partner-auth/partner-onboarding.service';
import { CorporateManagerOnboardingService } from '../corporate-auth/corporate-manager-onboarding.service';
import { CorporateBenefitPolicyService } from '../corporate/corporate-benefit-policy.service';
import { isConnectSyntheticEmail } from '../asaas/connect-checkout-identity';

type ConnectPlan = {
  id: string;
  name: string;
  pricePerMonth: number;
  tierIndex: number;
  description: string;
};

type ConnectDomain = {
  schemaVersion: number;
  connectFeePercent: number;
  dailyFeePercent: number;
  connectPlans: ConnectPlan[];
  modalityCatalog: string[];
  [key: string]: unknown;
};

function slugifyNetworkId(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 24);
  return `net_${slug || 'rede'}`;
}

function normalizeSocial(social?: Partial<NetworkSocialContacts>): NetworkSocialContacts {
  const base = emptyNetworkSocialContacts();
  if (!social) return base;
  return {
    website: social.website?.trim() ?? '',
    instagram: social.instagram?.trim() ?? '',
    facebook: social.facebook?.trim() ?? '',
    whatsapp: social.whatsapp?.trim() ?? '',
    tiktok: social.tiktok?.trim() ?? '',
    youtube: social.youtube?.trim() ?? '',
    linkedin: social.linkedin?.trim() ?? '',
  };
}

function withNormalizedNetworkLogo<T extends { logoUrl?: string | null }>(network: T): T {
  return {
    ...network,
    logoUrl: normalizeNextcloudPublicUrl(network.logoUrl ?? null),
  };
}

@Injectable()
export class AdminService {
  constructor(
    private readonly storage: NextcloudService,
    private readonly partnerAccess: PartnerAccessService,
    private readonly users: UsersService,
    private readonly modalities: ModalitiesService,
    private readonly corporateAccess: CorporateAccessService,
    private readonly corporateCompanies: CorporateCompaniesService,
    private readonly corporateEmployees: CorporateEmployeesService,
    private readonly corporateMonthlyStatements: CorporateMonthlyStatementsService,
    private readonly corporateInvoiceCheckout: CorporateInvoiceCheckoutService,
    private readonly payerMembershipFees: PayerMembershipFeeStatementService,
    private readonly unitCoordinates: UnitCoordinatesService,
    @InjectRepository(CommercialLead)
    private readonly commercialLeads: Repository<CommercialLead>,
    @InjectRepository(AccountReceivable)
    private readonly receivables: Repository<AccountReceivable>,
    @InjectRepository(AccountPayable)
    private readonly payables: Repository<AccountPayable>,
    @InjectRepository(Supplier)
    private readonly suppliers: Repository<Supplier>,
    @InjectRepository(EvolutionInstance)
    private readonly evolutionInstances: Repository<EvolutionInstance>,
    @InjectRepository(CompanyInvoice)
    private readonly companyInvoices: Repository<CompanyInvoice>,
    @InjectRepository(CompanyPaymentMethod)
    private readonly companyPaymentMethods: Repository<CompanyPaymentMethod>,
    @InjectRepository(CompanyBenefitSchedule)
    private readonly companyBenefitSchedules: Repository<CompanyBenefitSchedule>,
    @InjectRepository(CorporateManagerOnboardingInvite)
    private readonly corporateManagerOnboardingInvites: Repository<CorporateManagerOnboardingInvite>,
    @InjectRepository(CorporateManagerOnboardingCnpjChallenge)
    private readonly corporateManagerOnboardingCnpjChallenges: Repository<CorporateManagerOnboardingCnpjChallenge>,
    @InjectRepository(CorporateTermsAcceptance)
    private readonly corporateTermsAcceptances: Repository<CorporateTermsAcceptance>,
    @InjectRepository(HealthProfessional)
    private readonly healthProfessionals: Repository<HealthProfessional>,
    @InjectRepository(ClinicProfessionalLink)
    private readonly clinicProfessionalLinks: Repository<ClinicProfessionalLink>,
    @InjectRepository(ClinicManagerAccess)
    private readonly clinicManagerAccess: Repository<ClinicManagerAccess>,
    private readonly systemSettings: SystemSettingsService,
    private readonly partnerOnboarding: PartnerOnboardingService,
    private readonly corporateManagerOnboarding: CorporateManagerOnboardingService,
    private readonly associations: AssociationsService,
    private readonly benefitPolicy: CorporateBenefitPolicyService,
  ) {}

  async patchCompanyBenefitBounds(
    id: string,
    body: { benefitSubsidyMin?: number | null; benefitSubsidyMax?: number | null },
  ) {
    const company = await this.benefitPolicy.updateCompanyBounds(id, body);
    const policy = await this.benefitPolicy.getPolicySummary(company.id);
    return {
      ...(await this.companyDtoWithOwner(company)),
      benefitSubsidyMin: company.benefitSubsidyMin != null ? Number(company.benefitSubsidyMin) : null,
      benefitSubsidyMax: company.benefitSubsidyMax != null ? Number(company.benefitSubsidyMax) : null,
      benefitPolicy: policy,
    };
  }

  /** Persiste capa a partir da 1ª foto da galeria quando a unidade não tem capa. */
  ensureUnitHeroPhotos(unitIds: string[]): void {
    if (!unitIds.length) return;
    const idSet = new Set(unitIds);
    updateStoreIf((s) => {
      let changed = false;
      for (const unit of s.units) {
        if (!idSet.has(unit.id)) continue;
        if (ensureUnitHeroFromGallery(unit)) changed = true;
      }
      return changed;
    });
  }

  /** Anexa nome/slug da entidade Association nas unidades com `acafAssociate.associationId`. */
  async enrichAdminUnits(units: GymUnit[]): Promise<GymUnit[]> {
    this.ensureUnitHeroPhotos(units.map((u) => u.id));
    const associationIds = new Set(
      units.map((u) => u.acafAssociate?.associationId).filter((id): id is string => Boolean(id)),
    );
    if (!associationIds.size) {
      return units.map((u) => ({
        ...withAdminUnitPhotos(u),
        associateAssociation: undefined,
      }));
    }
    const rows = await this.associations.listAdmin();
    const byId = new Map(
      rows
        .filter((r) => associationIds.has(r.id))
        .map((r) => [r.id, { id: r.id, name: r.name, slug: r.slug }]),
    );
    return units.map((unit) => {
      const id = unit.acafAssociate?.associationId;
      const associateAssociation = id ? byId.get(id) : undefined;
      return { ...withAdminUnitPhotos(unit), associateAssociation };
    });
  }

  private withUnitCount(network: AdminNetwork): AdminNetwork & { unitCount: number } {
    const store = loadStore();
    return {
      ...network,
      unitCount: store.units.filter((u) => u.networkId === network.id).length,
    };
  }

  private networkUnitIds(store: ApiStore, networkId: string): string[] {
    return store.units.filter((unit) => unit.networkId === networkId).map((unit) => unit.id);
  }

  private countPrimaryMembersForUnits(store: ApiStore, unitIds: string[]): number {
    if (!unitIds.length) return 0;
    const unitIdSet = new Set(unitIds);
    return (store.connectMembers ?? []).filter(
      (member) => member.primaryUnitId && unitIdSet.has(member.primaryUnitId),
    ).length;
  }

  private countPrimaryMembersForUnit(store: ApiStore, unitId: string): number {
    return (store.connectMembers ?? []).filter((member) => member.primaryUnitId === unitId).length;
  }

  private purgeUnitData(store: ApiStore, unitId: string) {
    store.units = store.units.filter((unit) => unit.id !== unitId);
    delete store.payoutsByUnit[unitId];
    delete store.payoutHistoryByUnit[unitId];
    store.students = store.students.filter((student) => student.unitId !== unitId);
    store.checkInLog = store.checkInLog.filter((entry) => entry.unitId !== unitId);
    store.pendingCheckIns = store.pendingCheckIns.filter((entry) => entry.unitId !== unitId);
    store.issuedCodes = store.issuedCodes.filter((entry) => entry.unitId !== unitId);
    store.modalityReservations = (store.modalityReservations ?? []).filter(
      (entry) => entry.unitId !== unitId,
    );
    store.primaryGymChanges = (store.primaryGymChanges ?? []).filter(
      (entry) => entry.toUnitId !== unitId && entry.fromUnitId !== unitId,
    );

    for (const member of store.connectMembers ?? []) {
      if (member.primaryUnitId !== unitId) continue;
      member.primaryUnitId = null;
      member.primaryUnitName = null;
      member.primaryChosenAt = null;
      member.primaryFirstCheckInAt = null;
      member.primaryCheckInsSinceFirst = 0;
    }
  }

  private resetActiveNetworkIfNeeded(store: ApiStore, removedNetworkId: string) {
    if (store.networkId !== removedNetworkId) return;

    const fallbackNetwork = store.networks[0] ?? null;
    if (!fallbackNetwork) {
      store.networkId = '';
      store.networkName = '';
      store.activeUnitId = store.units[0]?.id ?? '';
      return;
    }

    store.networkId = fallbackNetwork.id;
    store.networkName = fallbackNetwork.name;
    store.activeUnitId =
      store.units.find((unit) => unit.networkId === fallbackNetwork.id)?.id ??
      store.units[0]?.id ??
      '';
  }

  private async assertNetworkCanBeRemoved(unitIds: string[]) {
    const store = loadStore();
    const primaryMembers = this.countPrimaryMembersForUnits(store, unitIds);
    if (primaryMembers > 0) {
      throw new BadRequestException(
        `Não é possível remover o parceiro: há ${primaryMembers} usuário(s) com academia principal nesta rede.`,
      );
    }
  }

  private async assertUnitCanBeRemoved(unitId: string) {
    const store = loadStore();
    const primaryMembers = this.countPrimaryMembersForUnit(store, unitId);
    if (primaryMembers > 0) {
      throw new BadRequestException(
        `Não é possível remover a unidade: há ${primaryMembers} usuário(s) com esta unidade como academia principal.`,
      );
    }
  }

  private async commercialOwnerName(userId?: string | null): Promise<string | null> {
    if (!userId) return null;
    const user = await this.users.findById(userId);
    return user?.name ?? null;
  }

  private async commercialOwnerNamesByIds(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    await Promise.all(
      unique.map(async (id) => {
        const name = await this.commercialOwnerName(id);
        if (name) map.set(id, name);
      }),
    );
    return map;
  }

  private async companyDtoWithOwner(
    company: Company,
    extras?: { managers?: number; employees?: number },
  ) {
    const dto = this.corporateCompanies.toCompanyDto(company, extras);
    return {
      ...dto,
      commercialOwnerName: await this.commercialOwnerName(company.commercialOwnerUserId),
    };
  }

  private getNetworkOrThrow(id: string): AdminNetwork {
    const store = loadStore();
    const network = store.networks.find((n) => n.id === id);
    if (!network) {
      throw new NotFoundException('Rede não encontrada.');
    }
    return network;
  }

  /** Parceiro: só pode editar rede se tiver ao menos uma unidade nela no JWT. */
  assertPartnerCanAccessNetwork(networkId: string, allowedUnitIds: string[]) {
    if (!allowedUnitIds.length) {
      throw new ForbiddenException('Sem acesso.');
    }
    const store = loadStore();
    const allowed = new Set(allowedUnitIds);
    const ok = store.units.some((u) => allowed.has(u.id) && u.networkId === networkId);
    if (!ok) {
      throw new ForbiddenException('Sem permissão para gerir esta rede.');
    }
  }

  getNetworkForPartner(networkId: string, unitIds: string[]) {
    this.assertPartnerCanAccessNetwork(networkId, unitIds);
    const network = this.getNetworkOrThrow(networkId);
    const isHealthNetwork = networkMovlyVertical(network) === 'health';
    return {
      id: network.id,
      name: network.name,
      logoUrl: normalizeNextcloudPublicUrl(network.logoUrl ?? null),
      social: network.social ?? emptyNetworkSocialContacts(),
      defaultConnectFeePercent: isHealthNetwork
        ? domainHealthFeePercent()
        : domainConnectFeePercent(),
      defaultDailyFeePercent: isHealthNetwork
        ? domainHealthFeePercent()
        : domainDailyFeePercent(),
      defaultHealthFeePercent: domainHealthFeePercent(),
      connectFeePercentOverride: network.connectFeePercentOverride ?? null,
      dailyFeePercentOverride: network.dailyFeePercentOverride ?? null,
    };
  }

  updateNetworkForPartner(
    networkId: string,
    patch: {
      name?: string;
      social?: Partial<NetworkSocialContacts>;
    },
    unitIds: string[],
  ) {
    this.assertPartnerCanAccessNetwork(networkId, unitIds);
    return this.updateNetwork(networkId, patch);
  }

  async uploadNetworkLogoForPartner(networkId: string, file: Express.Multer.File, unitIds: string[]) {
    this.assertPartnerCanAccessNetwork(networkId, unitIds);
    await this.uploadNetworkLogo(networkId, file);
    return this.getNetworkForPartner(networkId, unitIds);
  }
  listAssociationPortalUsers(associationId: string) {
    return this.users.listByAssociationId(associationId);
  }

  /** KPIs da lista Parceiros, separados por vertical Movly. */
  async getPartnersVerticalKpis() {
    const store = loadStore();
    const catalogUnits = store.units.filter((u) => store.networks.some((n) => n.id === u.networkId));
    const partnerAccessibleNetworkIds = await this.partnerAccess.networkIdsWithPartnerAccessFromUnits(
      catalogUnits.map((u) => ({ id: u.id, networkId: u.networkId })),
    );

    const summarizeVertical = (vertical: 'fitness' | 'health') => {
      const networks = store.networks.filter((n) => networkMovlyVertical(n) === vertical);
      const networkIds = new Set(networks.map((n) => n.id));
      const units = store.units.filter((u) => networkIds.has(u.networkId));
      const withPortalAccess = networks.filter((n) => partnerAccessibleNetworkIds.has(n.id)).length;
      return {
        networkCount: networks.length,
        unitCount: units.length,
        portalWithAccess: withPortalAccess,
      };
    };

    const healthProfessionalCount = await this.countActiveHealthProfessionalsForKpi();

    return {
      wellness: summarizeVertical('fitness'),
      health: {
        ...summarizeVertical('health'),
        professionalCount: healthProfessionalCount,
      },
    };
  }

  /** Perfis na base sem vínculo removido nem consultório solo não entram no KPI. */
  private async countActiveHealthProfessionalsForKpi(): Promise<number> {
    const linkedRows = await this.clinicProfessionalLinks
      .createQueryBuilder('l')
      .select('DISTINCT l.professional_id', 'professionalId')
      .where('l.status IN (:...statuses)', { statuses: ['pending', 'active'] })
      .getRawMany<{ professionalId: string }>();

    const soloRows = await this.healthProfessionals
      .createQueryBuilder('p')
      .select('p.id', 'id')
      .where('p.solo_unit_id IS NOT NULL')
      .andWhere("p.solo_unit_id <> ''")
      .getRawMany<{ id: string }>();

    const ids = new Set<string>();
    for (const row of linkedRows) {
      if (row.professionalId) ids.add(row.professionalId);
    }
    for (const row of soloRows) {
      if (row.id) ids.add(row.id);
    }
    return ids.size;
  }

  async getOverview() {
    const now = new Date();
    updateStoreIf((draft) => syncAssociateRepasseState(draft, now));
    const store = loadStore();
    const catalogUnits = store.units.filter((u) => store.networks.some((n) => n.id === u.networkId));
    const partnerAccessibleNetworkIds = await this.partnerAccess.networkIdsWithPartnerAccessFromUnits(
      catalogUnits.map((u) => ({ id: u.id, networkId: u.networkId })),
    );
    const partnerPortalAccess = {
      withAccessCount: store.networks.filter((n) => partnerAccessibleNetworkIds.has(n.id)).length,
      totalNetworks: store.networks.length,
    };
    const snapshot = await this.systemSettings.getAdminSnapshot();
    const domain = { ...(getDomain() as ConnectDomain), ...snapshot };
    const ar = getAssociateRepasseOverview(store, now);
    const instantaneousTier = resolveAcafRepasseTier(ar.payingLivesCount);
    const baseDiagnostics = diagnoseAssociatePayingLives(store);
    const prevMonth = previousAssociatePayingLivesMonthPrefix(baseDiagnostics.monthPrefix);
    const snapRows = normalizeAssociateRepasseSnapshots(store.associateRepasseSnapshots);
    const previousMonthPeakPayingLives = maxPayingLivesInCalendarMonth(snapRows, prevMonth);
    const payingDiagnostics = {
      ...baseDiagnostics,
      count: ar.payingLivesCount,
      previousMonthPrefix: prevMonth,
      previousMonthPeakPayingLives,
      previousMonthCheckInHolders: countCheckInPayingHoldersThisMonth(store, undefined, prevMonth),
    };
    const payingLivesSnapshots = normalizeAssociateRepasseSnapshots(store.associateRepasseSnapshots).map((s) => ({
      date: s.date,
      payingLivesCount: s.payingLivesCount,
    }));
    const payingLivesMonthlyHistory = buildPayingLivesMonthlyHistory(store).map((row) => {
      const snapshotPeak = maxPayingLivesInCalendarMonth(snapRows, row.monthKey);
      return {
        ...row,
        snapshotPeak,
      };
    });
    const [corporateCompanies, corporateEmployees] = await Promise.all([
      this.corporateAccess.countCompaniesOverview(),
      this.corporateEmployees.countEmployeesOverview(),
    ]);
    return {
      networks: store.networks,
      partnerPortalAccess,
      unitCount: store.units.length,
      planCount: domain.connectPlans?.length ?? 0,
      connectFeePercent: domain.connectFeePercent,
      dailyFeePercent: domain.dailyFeePercent,
      acafPayingLivesCount: ar.payingLivesCount,
      acafPayingLivesDiagnostics: payingDiagnostics,
      acafPayingLivesSnapshots: payingLivesSnapshots,
      acafPayingLivesMonthlyHistory: payingLivesMonthlyHistory,
      acafRepassePercent: ar.effectiveRepassePercent,
      acafRepasseTierId: ar.effectiveTierId,
      acafInstantaneousRepassePercent: ar.instantaneousRepassePercent,
      acafInstantaneousTierId: ar.instantaneousTierId,
      acafEffectiveRepasseSinceDate: ar.effectiveSinceDate,
      acafEffectiveRepasseUpdatedAt: ar.effectiveUpdatedAt,
      acafLastSnapshotDate: ar.lastSnapshotDate,
      acafNetChurnRolling: {
        maxNetChurnPercentAllowed: MAX_NET_CHURN_PERCENT_MONTHLY,
        percent: ar.netChurnRolling.netChurnPercent,
        referenceMonthKey: ar.netChurnRolling.referenceMonthKey || null,
        startDate: ar.netChurnRolling.startDate,
        endDate: ar.netChurnRolling.endDate,
        startCount: ar.netChurnRolling.startCount,
        endCount: ar.netChurnRolling.endCount,
        insufficientData: ar.netChurnRolling.insufficientData,
      },
      acafRepassePersistence: {
        daysRequiredToIncreaseRepasse: DAYS_TO_IMPROVE_REPASSE,
        daysRequiredToDecreaseRepasse: DAYS_TO_REDUCE_REPASSE,
        maxNetChurnPercentMonthly: MAX_NET_CHURN_PERCENT_MONTHLY,
        upgradeToBetterTier: ar.upgradeProgress
          ? {
              targetTierId: ar.upgradeProgress.targetTierId,
              targetRepassePercent: ar.upgradeProgress.targetRepassePercent,
              consecutiveDays: ar.upgradeProgress.consecutiveDays,
              requiredConsecutiveDays: ar.upgradeProgress.requiredConsecutiveDays,
              daysRemaining: ar.upgradeProgress.daysRemaining,
              blockedByNetChurn: ar.upgradeProgress.blockedByNetChurn,
              netChurnPercent: ar.upgradeProgress.netChurnPercent,
              churnReferenceMonthKey: ar.upgradeProgress.churnReferenceMonthKey,
            }
          : null,
        downgradeToWorseTier: ar.downgradeProgress
          ? {
              targetTierId: ar.downgradeProgress.targetTierId,
              targetRepassePercent: ar.downgradeProgress.targetRepassePercent,
              consecutiveDays: ar.downgradeProgress.consecutiveDays,
              requiredConsecutiveDays: ar.downgradeProgress.requiredConsecutiveDays,
              daysRemaining: ar.downgradeProgress.daysRemaining,
              blockedByNetChurn: ar.downgradeProgress.blockedByNetChurn,
              netChurnPercent: ar.downgradeProgress.netChurnPercent,
              churnReferenceMonthKey: ar.downgradeProgress.churnReferenceMonthKey,
            }
          : null,
      },
      acafRepasseTierMismatch: instantaneousTier.id !== ar.effectiveTierId,
      acafRepasseTiers: ACAF_REPASSE_TIERS.map((t) => ({
        id: t.id,
        min: t.min,
        max: t.max,
        repassePercent: t.repassePercent,
        bandLabel: formatAcafLivesBand(t),
        isEffectiveTier: t.id === ar.effectiveTierId,
        isInstantaneousTier: t.id === instantaneousTier.id,
      })),
      acafOverviewComputedAt: now.toISOString(),
      corporateBase: {
        companies: corporateCompanies,
        employees: corporateEmployees,
      },
    };
  }

  /**
   * Resumo das redes Saúde para a listagem de Parceiros:
   * - professionalCount: vínculos clínica–profissional pendentes ou ativos (mesmo critério do KPI);
   * - clinicManagerCount: gestores vinculados em acaf_clinic_manager_access;
   * - activeProfessionalWithAccess: algum usuário parceiro vinculado a uma unidade da rede cuja agenda
   *   não pertence a um profissional removido (inclui profissional autônomo na própria rede).
   */
  private async healthNetworkAccessStats(networkIds: string[]): Promise<
    Map<
      string,
      {
        professionalCount: number;
        clinicManagerCount: number;
        activeProfessionalWithAccess: boolean;
      }
    >
  > {
    const result = new Map<
      string,
      {
        professionalCount: number;
        clinicManagerCount: number;
        activeProfessionalWithAccess: boolean;
      }
    >();
    if (!networkIds.length) return result;
    for (const id of networkIds) {
      result.set(id, {
        professionalCount: 0,
        clinicManagerCount: 0,
        activeProfessionalWithAccess: false,
      });
    }

    const links = await this.clinicProfessionalLinks.find({
      where: { networkId: In(networkIds) },
    });
    const removedUnitIds = new Set(
      links.filter((l) => l.status === 'removed').map((l) => l.unitId),
    );
    for (const link of links) {
      if (link.status !== 'pending' && link.status !== 'active') continue;
      const stats = result.get(link.networkId);
      if (stats) stats.professionalCount += 1;
    }

    // Acesso de profissional: usuário vinculado a uma unidade da rede, ignorando unidades de
    // profissionais removidos (acessos órfãos anteriores à revogação na remoção).
    const store = loadStore();
    const healthIds = new Set(networkIds);
    const candidateUnits = store.units.filter(
      (unit) => healthIds.has(unit.networkId) && !removedUnitIds.has(unit.id),
    );
    const networksWithUnitAccess =
      await this.partnerAccess.networkIdsWithPartnerAccessFromUnits(
        candidateUnits.map((unit) => ({ id: unit.id, networkId: unit.networkId })),
      );
    for (const networkId of networksWithUnitAccess) {
      const stats = result.get(networkId);
      if (stats) stats.activeProfessionalWithAccess = true;
    }

    const managers = await this.clinicManagerAccess.find({
      where: { networkId: In(networkIds), role: 'manager' },
    });
    for (const manager of managers) {
      const stats = result.get(manager.networkId);
      if (stats) stats.clinicManagerCount += 1;
    }
    return result;
  }

  async listNetworks() {
    const store = loadStore();
    const owners = await this.commercialOwnerNamesByIds(
      store.networks.map((network) => network.commercialOwnerUserId),
    );
    const pendingInviteNetworkIds = await this.partnerOnboarding.networkIdsWithPendingInvite();
    const onboardingEmailMeta = await this.partnerOnboarding.listOnboardingEmailMetaByNetwork(
      store.networks,
      store,
    );

    const healthStats = await this.healthNetworkAccessStats(
      store.networks
        .filter((network) => networkMovlyVertical(network) === 'health')
        .map((network) => network.id),
    );

    return Promise.all(
      store.networks.map(async (network) => {
        const unitIds = this.networkUnitIds(store, network.id);
        const withCount = this.withUnitCount(network);
        const isHealth = networkMovlyVertical(network) === 'health';
        const health = isHealth
          ? healthStats.get(network.id) ?? {
              professionalCount: 0,
              clinicManagerCount: 0,
              activeProfessionalWithAccess: false,
            }
          : null;
        // Saúde: "equipe" do portal = gestores da clínica; acessos de unidades de profissionais
        // removidos não contam. Wellness mantém a contagem de usuários vinculados às unidades.
        const partnerUserCount = health
          ? health.clinicManagerCount
          : await this.partnerAccess.countLinkedUsersForUnits(unitIds);
        const hasPartnerUser = health
          ? health.clinicManagerCount > 0 || health.activeProfessionalWithAccess
          : partnerUserCount > 0;
        const invitePending = pendingInviteNetworkIds.has(network.id);
        const emailMeta = onboardingEmailMeta.get(network.id);
        const partnerInviteLinks = await this.partnerOnboarding.listPersistedInviteLinksForNetwork(network);
        return withNormalizedNetworkLogo({
          ...withCount,
          primaryMemberCount: this.countPrimaryMembersForUnits(store, unitIds),
          partnerUserCount,
          hasPartnerUser,
          ...(health
            ? {
                professionalCount: health.professionalCount,
                clinicManagerCount: health.clinicManagerCount,
              }
            : {}),
          invitePending,
          commercialOwnerName: network.commercialOwnerUserId
            ? owners.get(network.commercialOwnerUserId) ?? null
            : null,
          onboardingInviteEmail: emailMeta?.onboardingInviteEmail ?? null,
          onboardingInviteEmailSource: emailMeta?.onboardingInviteEmailSource ?? null,
          onboardingInviteEmailSentToday: emailMeta?.onboardingInviteEmailSentToday ?? false,
          partnerInviteKind: hasPartnerUser ? 'team' : 'onboarding',
          partnerInviteLinks,
        });
      }),
    );
  }

  /**
   * Nova rede com um único parceiro — copia logo e links da rede de origem (mantém aparência no app).
   */
  private createStandaloneNetworkFromTemplate(
    store: ApiStore,
    unitDisplayName: string,
    template: AdminNetwork,
  ): AdminNetwork {
    let trimmed = unitDisplayName.trim();
    if (!trimmed) trimmed = 'Parceiro';
    let id = slugifyNetworkId(trimmed);
    if (store.networks.some((n) => n.id === id)) {
      id = `${id}_${Date.now().toString(36).slice(-4)}`;
    }
    const network: AdminNetwork = {
      id,
      name: trimmed,
      logoUrl: template.logoUrl ?? null,
      social: template.social ? normalizeSocial(template.social) : emptyNetworkSocialContacts(),
      commercialOwnerUserId: template.commercialOwnerUserId ?? null,
      createdFromAdmin: true,
    };
    store.networks.push(network);
    return network;
  }

  async createNetwork(
    name: string,
    social?: Partial<NetworkSocialContacts>,
    commercialOwnerUserId?: string,
    movlyVertical?: 'fitness' | 'health',
  ) {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new BadRequestException('Informe o nome da rede.');
    }
    let created: AdminNetwork | null = null;
    updateStore((s) => {
      let id = slugifyNetworkId(trimmed);
      if (s.networks.some((n) => n.id === id)) {
        id = `${id}_${Date.now().toString(36).slice(-4)}`;
      }
      created = {
        id,
        name: trimmed,
        logoUrl: null,
        social: normalizeSocial(social),
        commercialOwnerUserId: commercialOwnerUserId ?? null,
        createdFromAdmin: true,
        movlyVertical: movlyVertical === 'health' ? 'health' : 'fitness',
      };
      s.networks.push(created);
    });
    const network = this.withUnitCount(created!);
    return {
      ...network,
      commercialOwnerName: await this.commercialOwnerName(network.commercialOwnerUserId),
    };
  }

  updateNetwork(
    id: string,
    patch: {
      name?: string;
      movlyVertical?: 'fitness' | 'health';
      logoUrl?: string | null;
      social?: Partial<NetworkSocialContacts>;
      connectFeePercentOverride?: number | null;
      dailyFeePercentOverride?: number | null;
      partnerContactEmail?: string | null;
      partnerContactName?: string | null;
      partnerContactPhone?: string | null;
      partnerContacts?: unknown;
    },
  ) {
    const current = loadStore();
    if (!current.networks.some((n) => n.id === id)) {
      throw new NotFoundException('Rede não encontrada.');
    }

    if (patch.name != null) {
      const trimmed = patch.name.trim();
      if (!trimmed) {
        throw new BadRequestException('Informe o nome da rede.');
      }
    }

    let normalizedPartnerContactEmail: string | undefined;
    if (patch.partnerContactEmail !== undefined) {
      const raw = patch.partnerContactEmail;
      if (raw === null || String(raw).trim() === '') {
        normalizedPartnerContactEmail = undefined;
      } else {
        const normalized = String(raw).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
          throw new BadRequestException('E-mail responsável do parceiro inválido.');
        }
        normalizedPartnerContactEmail = normalized;
      }
    }

    let normalizedPartnerContactName: string | undefined;
    if (patch.partnerContactName !== undefined) {
      const raw = patch.partnerContactName;
      if (raw === null || String(raw).trim() === '') {
        normalizedPartnerContactName = undefined;
      } else {
        const trimmed = String(raw).trim();
        if (trimmed.length < 2) {
          throw new BadRequestException('Informe o nome completo do contato principal (mínimo 2 caracteres).');
        }
        normalizedPartnerContactName = trimmed;
      }
    }

    let normalizedPartnerContactPhone: string | undefined;
    if (patch.partnerContactPhone !== undefined) {
      const raw = patch.partnerContactPhone;
      if (raw === null || String(raw).trim() === '') {
        normalizedPartnerContactPhone = undefined;
      } else {
        const digits = normalizeMobilePhone(String(raw));
        if (!isValidMobilePhone(digits)) {
          throw new BadRequestException(
            'Celular do contato principal inválido. Informe DDD + número com 9 dígitos (11 números).',
          );
        }
        normalizedPartnerContactPhone = digits;
      }
    }

    let normalizedPartnerContacts: NetworkPartnerContactEntry[] | undefined;
    if (patch.partnerContacts !== undefined) {
      normalizedPartnerContacts = (normalizeNetworkPartnerContacts(patch.partnerContacts) ?? []).map(
        (row) => ({ ...row, source: 'manual' as const }),
      );
    }

    let updated: AdminNetwork | null = null;
    updateStore((s) => {
      const network = s.networks.find((n) => n.id === id)!;
      if (patch.name != null) {
        network.name = patch.name.trim();
        if (s.networkId === id) {
          s.networkName = network.name;
        }
      }
      if (patch.logoUrl !== undefined) {
        network.logoUrl = patch.logoUrl;
      }
      if (patch.social !== undefined) {
        network.social = normalizeSocial(patch.social);
      }
      if (patch.movlyVertical !== undefined) {
        network.movlyVertical = patch.movlyVertical === 'health' ? 'health' : 'fitness';
      }
      const healthNetwork = networkMovlyVertical(network) === 'health';
      if (healthNetwork) {
        network.connectFeePercentOverride = undefined;
        if (patch.dailyFeePercentOverride !== undefined) {
          network.dailyFeePercentOverride =
            patch.dailyFeePercentOverride === null
              ? undefined
              : clampPlatformFeePercent(patch.dailyFeePercentOverride);
        }
      } else {
        if (patch.connectFeePercentOverride !== undefined) {
          network.connectFeePercentOverride =
            patch.connectFeePercentOverride === null
              ? undefined
              : clampPlatformFeePercent(patch.connectFeePercentOverride);
        }
        if (patch.dailyFeePercentOverride !== undefined) {
          network.dailyFeePercentOverride =
            patch.dailyFeePercentOverride === null
              ? undefined
              : clampPlatformFeePercent(patch.dailyFeePercentOverride);
        }
      }
      if (patch.partnerContactEmail !== undefined) {
        network.partnerContactEmail = normalizedPartnerContactEmail;
      }
      if (patch.partnerContactName !== undefined) {
        network.partnerContactName = normalizedPartnerContactName;
      }
      if (patch.partnerContactPhone !== undefined) {
        network.partnerContactPhone = normalizedPartnerContactPhone;
      }
      if (patch.partnerContacts !== undefined) {
        network.partnerContacts = normalizedPartnerContacts;
      }
      if (patch.movlyVertical !== undefined) {
        network.movlyVertical = patch.movlyVertical === 'health' ? 'health' : 'fitness';
      }
      updated = { ...network };

      recomputeConnectPayouts(s);
      for (const u of s.units) {
        if (u.networkId === id) {
          recalcDailyPassNetForOpenPayout(s, u.id);
        }
      }
    });

    return this.withUnitCount(updated!);
  }

  async deleteNetwork(id: string) {
    const current = loadStore();
    const network = current.networks.find((item) => item.id === id);
    if (!network) {
      throw new NotFoundException('Rede não encontrada.');
    }

    const unitIds = this.networkUnitIds(current, id);
    for (const unitId of unitIds) {
      await this.partnerAccess.removeAccessForUnit(unitId);
    }
    await this.assertNetworkCanBeRemoved(unitIds);

    updateStore((store) => {
      for (const unitId of unitIds) {
        this.purgeUnitData(store, unitId);
      }
      store.networks = store.networks.filter((item) => item.id !== id);
      this.resetActiveNetworkIfNeeded(store, id);
    });

    return { ok: true };
  }

  /**
   * Une várias redes numa só: todas as unidades passam para a rede `keeperNetworkId`;
   * as demais entradas de rede são removidas. Mantém nome, logo e redes sociais da rede mantida.
   */
  async mergeNetworks(keeperNetworkId: string, mergeNetworkIds: string[]): Promise<AdminNetwork & { unitCount: number }> {
    const unique = [...new Set(mergeNetworkIds.map((id) => id.trim()).filter(Boolean))];
    if (unique.length < 2) {
      throw new BadRequestException('Selecione pelo menos duas redes para agrupar.');
    }
    const keeperId = keeperNetworkId.trim();
    if (!unique.includes(keeperId)) {
      throw new BadRequestException('A rede a manter precisa estar entre as selecionadas.');
    }

    const snapshot = loadStore();
    const keeper = snapshot.networks.find((n) => n.id === keeperId);
    if (!keeper) {
      throw new NotFoundException('Rede a manter não encontrada.');
    }
    for (const id of unique) {
      if (!snapshot.networks.some((n) => n.id === id)) {
        throw new NotFoundException(`Rede não encontrada: ${id}.`);
      }
    }

    const others = unique.filter((id) => id !== keeperId);

    updateStore((store) => {
      const k = store.networks.find((n) => n.id === keeperId)!;
      for (const id of others) {
        const unitIds = this.networkUnitIds(store, id);
        for (const unitId of unitIds) {
          const unit = store.units.find((u) => u.id === unitId);
          if (unit) unit.networkId = keeperId;
        }
      }

      const removedSet = new Set(others);
      store.networks = store.networks.filter((n) => !removedSet.has(n.id));

      if (removedSet.has(store.networkId) || !store.networks.some((n) => n.id === store.networkId)) {
        store.networkId = k.id;
        store.networkName = k.name;
        const firstUnit = store.units.find((u) => u.networkId === k.id);
        if (firstUnit) store.activeUnitId = firstUnit.id;
      }
    });

    const after = loadStore();
    const merged = after.networks.find((n) => n.id === keeperId)!;
    return this.withUnitCount({ ...merged });
  }

  /**
   * Para cada unidade selecionada, cria uma nova rede (nome = nome da unidade) e move a unidade para ela.
   * Copia logo e redes sociais da rede de origem. Remove a rede de origem se ficar sem unidades.
   */
  async detachUnitsToOwnNetworks(
    sourceNetworkId: string,
    unitIds: string[],
  ): Promise<{
    created: { networkId: string; networkName: string; unitId: string }[];
    removedSourceNetwork: boolean;
  }> {
    const srcId = sourceNetworkId.trim();
    const uniqueUnitIds = [...new Set(unitIds.map((id) => id.trim()).filter(Boolean))];
    if (!srcId) {
      throw new BadRequestException('Informe a rede de origem.');
    }
    if (!uniqueUnitIds.length) {
      throw new BadRequestException('Selecione ao menos uma unidade.');
    }

    const snapshot = loadStore();
    const template = snapshot.networks.find((n) => n.id === srcId);
    if (!template) {
      throw new NotFoundException('Rede de origem não encontrada.');
    }

    for (const uid of uniqueUnitIds) {
      const u = snapshot.units.find((unit) => unit.id === uid);
      if (!u) {
        throw new NotFoundException(`Unidade não encontrada: ${uid}.`);
      }
      if (u.networkId !== srcId) {
        throw new BadRequestException(
          `A unidade "${u.unitName}" não pertence à rede atual (origem: ${srcId}).`,
        );
      }
    }

    const created: { networkId: string; networkName: string; unitId: string }[] = [];
    let removedSourceNetwork = false;

    updateStore((store) => {
      const tpl = store.networks.find((n) => n.id === srcId);
      if (!tpl) return;

      for (const uid of uniqueUnitIds) {
        const unit = store.units.find((u) => u.id === uid);
        if (!unit) continue;
        const displayName = unit.unitName.trim() || tpl.name.trim() || 'Parceiro';
        const newNet = this.createStandaloneNetworkFromTemplate(store, displayName, tpl);
        unit.networkId = newNet.id;
        created.push({
          networkId: newNet.id,
          networkName: newNet.name,
          unitId: unit.id,
        });
      }

      const stillInSource = store.units.some((u) => u.networkId === srcId);
      if (!stillInSource) {
        store.networks = store.networks.filter((n) => n.id !== srcId);
        removedSourceNetwork = true;
        this.resetActiveNetworkIfNeeded(store, srcId);
      }
    });

    return { created, removedSourceNetwork };
  }

  /**
   * Remove em lote redes criadas pela importação ACAF (`net_acaf_*`, inclusive `net_acaf_grp_*`).
   * Mesma regra de `deleteNetwork` para academia principal (app); vínculos de equipe parceira
   * são removidos automaticamente ao excluir.
   */
  async deleteAllAcafImportedNetworks(): Promise<{
    candidates: number;
    removed: number;
    skipped: { id: string; name: string; reason: string }[];
  }> {
    const store = loadStore();
    const targets = store.networks.filter((n) => n.id.startsWith('net_acaf_'));
    const skipped: { id: string; name: string; reason: string }[] = [];
    let removed = 0;

    for (const network of targets) {
      try {
        await this.deleteNetwork(network.id);
        removed += 1;
      } catch (err) {
        const reason =
          err instanceof BadRequestException || err instanceof NotFoundException
            ? String(err.message)
            : err instanceof Error
              ? err.message
              : 'Falha ao remover.';
        skipped.push({ id: network.id, name: network.name, reason });
      }
    }

    return {
      candidates: targets.length,
      removed,
      skipped,
    };
  }

  async uploadNetworkLogo(id: string, file: Express.Multer.File) {
    this.getNetworkOrThrow(id);
    const { publicUrl } = await this.storage.uploadNetworkLogo(id, file);
    return this.updateNetwork(id, { logoUrl: publicUrl });
  }

  private getUnitOrThrow(unitId: string): GymUnit {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) {
      throw new NotFoundException('Unidade não encontrada.');
    }
    return unit;
  }

  private findUnitInList(units: GymUnit[], unitId: string) {
    const unit = units.find((u) => u.id === unitId) ?? null;
    return unit ? withAdminUnitPhotos(unit) : null;
  }

  async uploadUnitHeroPhoto(unitId: string, file: Express.Multer.File) {
    this.getUnitOrThrow(unitId);
    const { publicUrl } = await this.storage.uploadUnitPhoto(unitId, file, 'hero');
    updateStore((s) => {
      const unit = s.units.find((u) => u.id === unitId);
      if (!unit) return;
      unit.heroPhotoDataUrl = publicUrl;
    });
    return this.findUnitInList(this.listUnits(), unitId);
  }

  async uploadUnitGalleryPhotos(unitId: string, files: Express.Multer.File[]) {
    const unit = this.getUnitOrThrow(unitId);
    const maxGallery = 8;
    const remaining = maxGallery - unit.galleryPhotoDataUrls.length;
    if (remaining <= 0) {
      throw new BadRequestException('A galeria já atingiu o limite de 8 fotos.');
    }
    const batch = files.slice(0, remaining);
    if (!batch.length) {
      throw new BadRequestException('Envie ao menos uma foto.');
    }

    const uploaded: string[] = [];
    for (const file of batch) {
      const fileName = `gallery-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const { publicUrl } = await this.storage.uploadUnitPhoto(unitId, file, fileName);
      uploaded.push(publicUrl);
    }

    updateStore((s) => {
      const current = s.units.find((u) => u.id === unitId);
      if (!current) return;
      current.galleryPhotoDataUrls = [...current.galleryPhotoDataUrls, ...uploaded].slice(0, maxGallery);
      ensureUnitHeroFromGallery(current);
    });

    return this.findUnitInList(this.listUnits(), unitId);
  }

  removeUnitHeroPhoto(unitId: string) {
    this.getUnitOrThrow(unitId);
    updateStore((s) => {
      const unit = s.units.find((u) => u.id === unitId);
      if (!unit) return;
      unit.heroPhotoDataUrl = null;
    });
    return this.findUnitInList(this.listUnits(), unitId);
  }

  setUnitHeroFromGallery(unitId: string, index: number) {
    const unit = this.getUnitOrThrow(unitId);
    const url = unit.galleryPhotoDataUrls[index];
    if (!url) {
      throw new BadRequestException('Foto não encontrada na galeria.');
    }
    updateStore((s) => {
      const current = s.units.find((u) => u.id === unitId);
      if (!current) return;
      current.heroPhotoDataUrl = url;
    });
    return this.findUnitInList(this.listUnits(), unitId);
  }

  removeUnitGalleryPhoto(unitId: string, index: number) {
    const unit = this.getUnitOrThrow(unitId);
    if (index < 0 || index >= unit.galleryPhotoDataUrls.length) {
      throw new BadRequestException('Foto não encontrada na galeria.');
    }
    const removedUrl = unit.galleryPhotoDataUrls[index];
    updateStore((s) => {
      const current = s.units.find((u) => u.id === unitId);
      if (!current) return;
      current.galleryPhotoDataUrls = current.galleryPhotoDataUrls.filter((_, i) => i !== index);
      if (current.heroPhotoDataUrl === removedUrl) {
        current.heroPhotoDataUrl = null;
      }
      ensureUnitHeroFromGallery(current);
    });
    return this.findUnitInList(this.listUnits(), unitId);
  }

  listUnits(networkId?: string) {
    const store = loadStore();
    const networkMap = new Map(store.networks.map((n) => [n.id, n.name]));
    let units = store.units;
    if (networkId) {
      units = units.filter((u) => u.networkId === networkId);
    }
    return units.map((unit) => ({
      ...unit,
      networkName: networkMap.get(unit.networkId) ?? unit.networkId,
      primaryMemberCount: this.countPrimaryMembersForUnit(store, unit.id),
    }));
  }

  async createUnit(body: {
    networkId: string;
    unitName: string;
    zip?: string;
    address?: string;
    number?: string;
    complement?: string;
    neighborhood: string;
    city: string;
    state?: string;
    openHours?: string;
    weeklySchedule?: UnitWeeklySchedule;
    description?: string;
  }) {
    const networkId = body.networkId?.trim();
    const unitName = body.unitName?.trim() ?? '';
    const neighborhood = body.neighborhood?.trim() ?? '';
    const city = body.city?.trim() ?? '';
    const address = body.address?.trim() ?? '';
    const zip = body.zip?.replace(/\D/g, '') ?? '';
    if (!networkId || !unitName || !neighborhood || !city || !address || zip.length !== 8) {
      throw new BadRequestException('Informe rede, nome, CEP, logradouro, bairro e cidade.');
    }

    const current = loadStore();
    if (!current.networks.some((n) => n.id === networkId)) {
      throw new NotFoundException('Rede não encontrada.');
    }

    const weeklySchedule = normalizeWeeklySchedule(body.weeklySchedule);

    let unit = buildNewUnit(current, {
      networkId,
      unitName,
      neighborhood,
      city,
      zip,
      address,
      number: body.number,
      complement: body.complement,
      state: body.state,
      weeklySchedule,
      description: body.description,
    });
    unit = await this.unitCoordinates.applyToUnit(unit);

    updateStore((s) => {
      s.units.push(unit);
      const monthLabel = Object.values(s.payoutsByUnit)[0]?.monthLabel ?? currentMonthLabelBr();
      s.payoutsByUnit[unit.id] = emptyMonthlyPayout(monthLabel);
      s.payoutHistoryByUnit[unit.id] = [s.payoutsByUnit[unit.id]];
    });
    return await this.enrichAdminUnits(this.listUnits(networkId));
  }

  async updateUnit(unitId: string, patch: Partial<GymUnit>) {
    const current = loadStore();
    const idx = current.units.findIndex((u) => u.id === unitId);
    if (idx < 0) {
      throw new NotFoundException('Unidade não encontrada.');
    }
    if (patch.networkId && !current.networks.some((n) => n.id === patch.networkId)) {
      throw new NotFoundException('Rede não encontrada.');
    }

    const before = current.units[idx];
    const {
      heroPhotoDataUrl,
      galleryPhotoDataUrls,
      acafAssociate: acafPatch,
      connectFeePercentOverride,
      dailyFeePercentOverride,
      ...rest
    } = patch;
    let next: GymUnit = { ...before, ...rest, id: unitId };

    if (connectFeePercentOverride !== undefined) {
      next.connectFeePercentOverride =
        connectFeePercentOverride === null ? undefined : clampPlatformFeePercent(connectFeePercentOverride);
    }
    if (dailyFeePercentOverride !== undefined) {
      next.dailyFeePercentOverride =
        dailyFeePercentOverride === null ? undefined : clampPlatformFeePercent(dailyFeePercentOverride);
    }

    if (verticalForUnit(current, before) === 'health') {
      next.connectFeePercentOverride = undefined;
    }

    if (acafPatch !== undefined) {
      const priorAssociate: AcafAssociateMeta | undefined = before.acafAssociate;
      const {
        cnpj: patchCnpj,
        associationId: patchAssociationId,
        importSource: _ignoredSource,
        importedAt: patchImportedAt,
        ...acafRest
      } = acafPatch as Partial<AcafAssociateMeta> & { cnpj?: string };

      let nextAssociationId = priorAssociate?.associationId;
      if (patchAssociationId !== undefined) {
        const raw = patchAssociationId == null ? '' : String(patchAssociationId).trim();
        if (!raw) {
          nextAssociationId = undefined;
        } else {
          const row = await this.associations.getById(raw);
          if (!row) {
            throw new BadRequestException('Associação (agrupador) não encontrada.');
          }
          nextAssociationId = row.id;
        }
      }

      const listed =
        acafRest.listed !== undefined ? acafRest.listed : (priorAssociate?.listed ?? true);

      if (priorAssociate && isImportedAssociateMeta(priorAssociate)) {
        const cnpjLocked = priorAssociate.cnpj;
        next.acafAssociate = {
          ...priorAssociate,
          ...acafRest,
          cnpj: cnpjLocked,
          associationId: nextAssociationId,
          importSource: priorAssociate.importSource,
          importedAt:
            patchImportedAt !== undefined && patchImportedAt !== null
              ? String(patchImportedAt)
              : priorAssociate.importedAt,
          listed,
        };
      } else {
        const priorMeta = priorAssociate;
        let nextCnpj = priorMeta?.cnpj ?? '';
        if (patchCnpj !== undefined) {
          const digits = normalizeCnpj(String(patchCnpj));
          if (digits && !isValidCnpj(digits)) {
            throw new BadRequestException('CNPJ inválido.');
          }
          nextCnpj = digits;
        } else if (!priorMeta && patchCnpj === undefined) {
          nextCnpj = '';
        }

        if (nextCnpj) {
          const clash = current.units.find(
            (u) => u.id !== unitId && u.acafAssociate?.cnpj === nextCnpj,
          );
          if (clash) {
            throw new BadRequestException('CNPJ já cadastrado em outra unidade.');
          }
        }

        const legalName =
          acafRest.legalName !== undefined
            ? String(acafRest.legalName).trim()
            : (priorMeta?.legalName ?? '');
        const association =
          acafRest.association !== undefined
            ? String(acafRest.association).trim()
            : (priorMeta?.association ?? '');
        const signedAt =
          acafRest.signedAt !== undefined ? String(acafRest.signedAt) : (priorMeta?.signedAt ?? '');
        const contactEmail =
          acafRest.contactEmail !== undefined
            ? String(acafRest.contactEmail).trim().toLowerCase()
            : (priorMeta?.contactEmail ?? '');
        const contactPhone =
          acafRest.contactPhone !== undefined ? acafRest.contactPhone : priorMeta?.contactPhone;
        const complement =
          acafRest.complement !== undefined ? acafRest.complement : priorMeta?.complement;

        const hasContent =
          Boolean(nextCnpj) ||
          Boolean(legalName) ||
          Boolean(association) ||
          Boolean(signedAt) ||
          Boolean(contactEmail) ||
          Boolean(contactPhone) ||
          Boolean(complement) ||
          nextAssociationId !== undefined ||
          listed === false;

        if (priorMeta || hasContent) {
          const createdAt =
            priorMeta && isAdminManualAssociateMeta(priorMeta)
              ? priorMeta.importedAt
              : new Date().toISOString();
          next.acafAssociate = {
            associationId: nextAssociationId,
            cnpj: nextCnpj,
            legalName,
            association,
            signedAt,
            contactEmail,
            contactPhone,
            complement,
            memberApiContacts: priorMeta?.memberApiContacts,
            externalMemberApi: priorMeta?.externalMemberApi,
            externalSyncLocked: priorMeta?.externalSyncLocked,
            partnerTouchedAt: priorMeta?.partnerTouchedAt,
            importSource:
              priorMeta && isAdminManualAssociateMeta(priorMeta)
                ? priorMeta.importSource
                : ADMIN_MANUAL_ASSOCIATE_SOURCE,
            importedAt: createdAt,
            listed,
          };
        } else if (priorMeta && isAdminManualAssociateMeta(priorMeta)) {
          next.acafAssociate = undefined;
        }
      }
    }
    if (heroPhotoDataUrl !== undefined && isRemotePhotoUrl(heroPhotoDataUrl)) {
      next.heroPhotoDataUrl = heroPhotoDataUrl;
    }
    if (
      galleryPhotoDataUrls !== undefined &&
      galleryPhotoDataUrls.every((url) => isRemotePhotoUrl(url))
    ) {
      next.galleryPhotoDataUrls = galleryPhotoDataUrls;
    }
    if (patch.weeklySchedule) {
      next.weeklySchedule = normalizeWeeklySchedule(patch.weeklySchedule);
      next.openHours = formatOpenHoursSummary(next.weeklySchedule);
    }
    next = await this.unitCoordinates.applyIfNeeded(before, next);
    assertHealthUnitPatch(current, next);

    updateStore((s) => {
      const i = s.units.findIndex((u) => u.id === unitId);
      if (i < 0) return;
      s.units[i] = next;
      recomputeConnectPayouts(s);
      recalcDailyPassNetForOpenPayout(s, unitId);
    });

    return await this.enrichAdminUnits(this.listUnits());
  }

  listUnitCheckIns(unitId: string, todayOnly = true) {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) {
      throw new NotFoundException('Unidade não encontrada.');
    }
    return {
      unitId,
      unitName: unit.unitName,
      entries: listCheckInsForUnit(store, unitId, { todayOnly, limit: 50 }),
    };
  }

  async listUnitPrimaryMembers(unitId: string) {
    const unit = this.getUnitOrThrow(unitId);
    const store = loadStore();
    let clients = listUnitPrimaryMemberRows(store, unitId);
    const userIds = [...new Set(clients.map((row) => row.userId).filter(Boolean))] as string[];
    if (userIds.length) {
      const usersById = new Map<string, Awaited<ReturnType<UsersService['toSafeUser']>>>();
      await Promise.all(
        userIds.map(async (id) => {
          const user = await this.users.findById(id);
          if (user) usersById.set(id, this.users.toSafeUser(user));
        }),
      );
      clients = clients.map((row) => {
        if (!row.userId) return row;
        const platform = usersById.get(row.userId);
        if (!platform) return row;
        const platformEmail = platform.email?.trim();
        const rowEmail = row.email?.trim();
        const email =
          platformEmail && !isConnectSyntheticEmail(platformEmail)
            ? platformEmail
            : rowEmail && !isConnectSyntheticEmail(rowEmail)
              ? rowEmail
              : platformEmail || rowEmail;
        return {
          ...row,
          name: platform.name?.trim() || row.name,
          email,
          cpf: platform.cpf || row.cpf,
        };
      });
    }
    return {
      unitId,
      unitName: unit.unitName,
      total: clients.length,
      clients,
    };
  }

  cancelUnitCheckIn(unitId: string, entryId: string) {
    const current = loadStore();
    const unit = current.units.find((u) => u.id === unitId);
    if (!unit) {
      throw new NotFoundException('Unidade não encontrada.');
    }

    let removed: import('./types').CheckInLogEntry | null = null;
    updateStore((s) => {
      removed = cancelCheckInEntry(s, entryId, unitId);
    });

    if (!removed) {
      throw new NotFoundException('Check-in não encontrado nesta unidade.');
    }

    return { ok: true, removed };
  }

  async deleteUnit(unitId: string) {
    const current = loadStore();
    const unit = current.units.find((u) => u.id === unitId);
    if (!unit) {
      throw new NotFoundException('Unidade não encontrada.');
    }

    await this.partnerAccess.removeAccessForUnit(unitId);
    await this.assertUnitCanBeRemoved(unitId);

    const networkId = unit.networkId;

    updateStore((s) => {
      this.purgeUnitData(s, unitId);
      if (s.activeUnitId === unitId) {
        const fallback =
          s.units.find((u) => u.networkId === networkId) ?? s.units[0] ?? null;
        if (fallback) {
          s.activeUnitId = fallback.id;
          s.networkId = fallback.networkId;
          const network = s.networks.find((n) => n.id === fallback.networkId);
          if (network) s.networkName = network.name;
        } else {
          s.activeUnitId = '';
        }
      }
    });

    return { ok: true, networkId };
  }

  searchUsers(query: string) {
    return this.users.search(query);
  }

  /** @deprecated Use searchUsers */
  searchPlatformUsers(query: string) {
    return this.searchUsers(query);
  }

  createPlatformUser(body: {
    name: string;
    email: string;
    cpf: string;
    password: string;
  }) {
    return this.users.createWithPassword(body);
  }

  listUnitPartnerUsers(unitId: string) {
    this.getUnitOrThrow(unitId);
    return this.partnerAccess.listUnitPartnerUsers(unitId);
  }

  async addUnitPartnerUser(
    unitId: string,
    body: {
      userId?: string;
      name?: string;
      email?: string;
      cpf?: string;
      password?: string;
    },
  ) {
    this.getUnitOrThrow(unitId);

    if (body.userId) {
      return this.partnerAccess.linkUserToUnit(unitId, body.userId);
    }

    if (!body.name || !body.email || !body.cpf || !body.password) {
      throw new BadRequestException(
        'Informe userId ou os dados para cadastrar um novo usuário (nome, e-mail, CPF e senha).',
      );
    }

    const created = await this.users.createWithPassword({
      name: body.name,
      email: body.email,
      cpf: body.cpf,
      password: body.password,
    });
    return this.partnerAccess.linkUserToUnit(unitId, created.id);
  }

  async removeUnitPartnerUser(unitId: string, userId: string) {
    this.getUnitOrThrow(unitId);
    await this.partnerAccess.unlinkUserFromUnit(unitId, userId);
    return { ok: true };
  }

  async getConnectDomain(): Promise<ConnectDomain> {
    const domain = getDomain() as ConnectDomain;
    const snapshot = await this.systemSettings.getAdminSnapshot();
    domain.connectFeePercent = snapshot.connectFeePercent;
    domain.dailyFeePercent = snapshot.dailyFeePercent;
    domain.healthFeePercent = snapshot.healthFeePercent;
    domain.evolutionApiBaseUrl = snapshot.evolutionApiBaseUrl;
    domain.evolutionApiKeySet = snapshot.evolutionApiKeySet;
    domain.evolutionApiKey = snapshot.evolutionApiKeySet ? '••••••••' : '';
    domain.apiPublicBaseUrl = snapshot.apiPublicBaseUrl;
    domain.evolutionWebhookUrl = snapshot.evolutionWebhookUrl;
    domain.checkInMaxRadiusKm = snapshot.checkInMaxRadiusKm;
    const checkInGeo = (domain.checkInGeo as { maxRadiusKm?: number } | undefined) ?? {};
    domain.checkInGeo = { ...checkInGeo, maxRadiusKm: snapshot.checkInMaxRadiusKm };
    domain.gymSwitchMinCheckinsAtUnit = snapshot.gymSwitchMinCheckinsAtUnit;
    domain.modalityCatalog = await this.modalities.listActiveNames('wellness');
    domain.healthSpecialtyCatalog = await this.modalities.listActiveNames('health');
    return domain;
  }

  async updateConnectDomain(body: {
    connectFeePercent?: number;
    dailyFeePercent?: number;
    healthFeePercent?: number;
    checkInMaxRadiusKm?: number;
    gymSwitchMinCheckinsAtUnit?: number;
    corporateBenefitPerMonth?: number;
    corporateBenefitMin?: number;
    corporateBenefitMax?: number;
    connectPlans?: ConnectPlan[];
    evolutionApiBaseUrl?: string;
    evolutionApiKey?: string;
    apiPublicBaseUrl?: string;
  }) {
    const domain = { ...(getDomain() as ConnectDomain) };
    let domainPersisted = false;

    const roundMoney = (n: number) => Math.round(n * 100) / 100;
    const parseMoneyField = (value: number, label: string): number => {
      const v = roundMoney(Number(value));
      if (!Number.isFinite(v) || v < 0) {
        throw new BadRequestException(`${label}: informe um valor em reais válido (≥ 0).`);
      }
      return v;
    };

    if (body.connectFeePercent != null) {
      await this.systemSettings.set('connectFeePercent', String(body.connectFeePercent));
      domain.connectFeePercent = body.connectFeePercent;
    }
    if (body.dailyFeePercent != null) {
      await this.systemSettings.set('dailyFeePercent', String(body.dailyFeePercent));
      domain.dailyFeePercent = body.dailyFeePercent;
    }
    if (body.healthFeePercent != null) {
      await this.systemSettings.set(SYSTEM_SETTING_KEYS.healthFeePercent, String(body.healthFeePercent));
      domain.healthFeePercent = body.healthFeePercent;
    }
    if (body.checkInMaxRadiusKm != null) {
      const km = normalizeCheckInMaxRadiusKmInput(body.checkInMaxRadiusKm);
      await this.systemSettings.set(SYSTEM_SETTING_KEYS.checkInMaxRadiusKm, String(km));
    }
    if (body.gymSwitchMinCheckinsAtUnit != null) {
      const n = normalizeGymSwitchMinCheckinsAtUnitInput(body.gymSwitchMinCheckinsAtUnit);
      await this.systemSettings.set(SYSTEM_SETTING_KEYS.gymSwitchMinCheckinsAtUnit, String(n));
    }
    if (body.corporateBenefitPerMonth != null) {
      domain.corporateBenefitPerMonth = parseMoneyField(
        body.corporateBenefitPerMonth,
        'Repasse padrão',
      );
      domainPersisted = true;
    }
    if (body.corporateBenefitMin != null) {
      domain.corporateBenefitMin = parseMoneyField(body.corporateBenefitMin, 'Repasse mínimo');
      domainPersisted = true;
    }
    if (body.corporateBenefitMax != null) {
      domain.corporateBenefitMax = parseMoneyField(body.corporateBenefitMax, 'Repasse máximo');
      domainPersisted = true;
    }
    if (domainPersisted) {
      const min = Number(domain.corporateBenefitMin ?? 0);
      const max = Number(domain.corporateBenefitMax ?? 799.9);
      if (min > max) {
        throw new BadRequestException('O repasse mínimo não pode ser maior que o repasse máximo.');
      }
      const defaultAmount = Number(domain.corporateBenefitPerMonth ?? 44.9);
      if (defaultAmount < min || defaultAmount > max) {
        throw new BadRequestException(
          'O repasse padrão deve estar entre o mínimo e o máximo configurados.',
        );
      }
      saveDomain(domain);
    }

    if (body.connectPlans) {
      domain.connectPlans = normalizeConnectPlans(body.connectPlans);
    }
    if (body.evolutionApiBaseUrl !== undefined) {
      const value = normalizeEvolutionBaseUrl(String(body.evolutionApiBaseUrl ?? ''));
      await this.systemSettings.set('evolutionApiBaseUrl', value);
      domain.evolutionApiBaseUrl = value;
      await this.evolutionInstances
        .createQueryBuilder()
        .update(EvolutionInstance)
        .set({ baseUrl: value })
        .execute();
    }
    if (body.apiPublicBaseUrl !== undefined) {
      const raw = String(body.apiPublicBaseUrl ?? '').trim().replace(/\/+$/, '');
      if (raw) {
        normalizeEvolutionBaseUrl(raw);
      }
      await this.systemSettings.set(SYSTEM_SETTING_KEYS.apiPublicBaseUrl, raw);
      domain.apiPublicBaseUrl = raw;
    }
    if (body.evolutionApiKey !== undefined) {
      const trimmed = String(body.evolutionApiKey ?? '').trim();
      if (!trimmed) {
        throw new BadRequestException('Informe a chave de integração WhatsApp.');
      }
      await this.systemSettings.set('evolutionApiKey', trimmed);
      await this.evolutionInstances
        .createQueryBuilder()
        .update(EvolutionInstance)
        .set({ apiKey: trimmed })
        .execute();
    }
    if (body.connectPlans) {
      try {
        saveDomain(domain);
      } catch {
        /* planos permanecem no JSON */
      }
    }
    return this.getConnectDomain();
  }

  listModalities(catalog: 'wellness' | 'health' = 'wellness') {
    return this.modalities.findAll(catalog);
  }

  createModality(name: string, catalog?: 'wellness' | 'health') {
    return this.modalities.create(name, catalog ?? 'wellness');
  }

  updateModality(
    id: string,
    patch: { name?: string; sortOrder?: number; active?: boolean },
  ) {
    return this.modalities.update(id, patch);
  }

  deleteModality(id: string) {
    return this.modalities.remove(id);
  }

  reorderModalities(ids: string[], catalog?: 'wellness' | 'health') {
    return this.modalities.reorder(ids, catalog ?? 'wellness');
  }

  async listCompanies(status?: CompanyStatus) {
    const rows = await this.corporateAccess.listCompanies(status);
    if (!rows.length) return [];

    const companyIds = rows.map((company) => company.id);
    const paidInvoiceTotalByCompany = await this.paidInvoiceTotalsByCompanyIds(companyIds);
    const receivableCountByCompany = await this.receivableCountsByCompanyIds(companyIds);
    const payableCountByCompany = await this.payableCountsByCompanyCnpj(rows);

    const result = [];
    for (const company of rows) {
      const managers = await this.corporateAccess.listCompanyManagers(company.id);
      const employees = await this.corporateEmployees.listEmployees(company.id);
      const deletion = buildCompanyDeletionMeta({
        paidInvoiceTotal: paidInvoiceTotalByCompany.get(company.id) ?? 0,
        receivableCount: receivableCountByCompany.get(company.id) ?? 0,
        payableCount: payableCountByCompany.get(company.id) ?? 0,
      });
      const managerOnboardingInvite =
        managers.length === 0
          ? await this.corporateManagerOnboarding.describePersistedInvite(company)
          : null;
      result.push({
        ...(await this.companyDtoWithOwner(company, {
          managers: managers.length,
          employees: employees.length,
        })),
        ...deletion,
        managerOnboardingInvite,
      });
    }
    return result;
  }

  async getCompany(id: string) {
    const company = await this.corporateAccess.findCompanyById(id);
    if (!company) throw new NotFoundException('Empresa não encontrada.');
    const managers = await this.corporateAccess.listCompanyManagers(id);
    const employees = await this.corporateEmployees.listEmployees(id);
    const deletion = await this.buildCompanyDeletionMetaForCompany(company);
    const managerOnboardingInvite =
      managers.length === 0
        ? await this.corporateManagerOnboarding.describePersistedInvite(company)
        : null;

    return {
      ...(await this.companyDtoWithOwner(company, {
        managers: managers.length,
        employees: employees.length,
      })),
      ...deletion,
      managerOnboardingInvite,
      managers,
      employees,
    };
  }

  createCompanyManagerOnboardingInvite(companyId: string, createdByUserId: string | null) {
    return this.corporateManagerOnboarding.getOrCreateAdminPersistedInvite(companyId, createdByUserId);
  }

  sendCompanyManagerOnboardingInviteEmail(
    companyId: string,
    createdByUserId: string | null,
    body?: { forceResend?: boolean; to?: string },
  ) {
    return this.corporateManagerOnboarding.sendInviteEmail(companyId, createdByUserId, body);
  }

  async updateCompanyStatus(id: string, status: CompanyStatus, actingUserId?: string) {
    const company = await this.corporateAccess.updateCompanyStatus(id, status, actingUserId);
    return this.companyDtoWithOwner(company);
  }

  async createCompany(
    body: {
      legalName: string;
      tradeName?: string;
      cnpj?: string;
      email?: string;
      phone?: string;
    },
    commercialOwnerUserId?: string,
  ) {
    const created = await this.corporateCompanies.createByAdmin({
      ...body,
      commercialOwnerUserId,
    });
    const company = await this.corporateAccess.findCompanyById(created.id);
    if (!company) throw new NotFoundException('Empresa não encontrada após cadastro.');
    return this.companyDtoWithOwner(company, { managers: 0, employees: 0 });
  }

  addCompanyManager(companyId: string, userId: string) {
    return this.corporateAccess.linkUserToCompany(companyId, userId);
  }

  async removeCompanyManager(companyId: string, userId: string) {
    const company = await this.corporateAccess.findCompanyById(companyId);
    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    const employees = await this.corporateEmployees.listEmployees(companyId);
    const asEmployee = employees.find((row) => row.userId === userId);
    if (asEmployee) {
      await this.corporateEmployees.removeEmployee(companyId, asEmployee.id);
    }

    await this.corporateAccess.unlinkUserFromCompany(companyId, userId);
    return { ok: true };
  }

  async deleteCompany(id: string) {
    const company = await this.corporateAccess.findCompanyById(id);
    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    const deletion = await this.buildCompanyDeletionMetaForCompany(company);
    if (!deletion.canDelete) {
      throw new BadRequestException(deletion.deleteBlockedReason ?? 'Não é possível excluir a empresa.');
    }

    await this.removeCompanyRecord(id);
    return { ok: true };
  }

  /**
   * Admin: apaga faturas corporativas, lançamentos financeiros vinculados e histórico de uso,
   * depois remove o cadastro (operação irreversível).
   */
  async forceDeleteCompany(id: string) {
    const company = await this.corporateAccess.findCompanyById(id);
    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    await this.purgeCompanyFinancialHistory(company);
    await this.removeCompanyRecord(id);
    return { ok: true, forced: true };
  }

  private async removeCompanyRecord(id: string) {
    await this.commercialLeads.update({ convertedCompanyId: id }, { convertedCompanyId: null });
    await this.corporateTermsAcceptances.delete({ companyId: id });
    await this.corporateEmployees.removeAllForCompany(id);
    await this.corporateAccess.deleteCompany(id);
  }

  private async purgeCompanyFinancialHistory(company: Company) {
    const companyId = company.id;

    const employees = await this.corporateEmployees.listEmployees(companyId);
    for (const employee of employees) {
      await this.corporateEmployees.forceRemoveEmployeeFromCompany(companyId, employee.id);
    }

    await this.companyInvoices.delete({ companyId });
    await this.companyPaymentMethods.delete({ companyId });
    await this.companyBenefitSchedules.delete({ companyId });
    await this.corporateManagerOnboardingInvites.delete({ companyId });
    await this.corporateManagerOnboardingCnpjChallenges.delete({ companyId });

    const receivableRows = await this.receivables.find({
      where: { payerKind: 'company', payerRefId: companyId },
    });
    for (const row of receivableRows) {
      row.status = CashEntryStatus.CANCELLED;
      await this.receivables.save(row);
      await this.receivables.remove(row);
    }

    const companyDocument = company.cnpj?.replace(/\D/g, '') ?? '';
    if (companyDocument) {
      const supplierRows = await this.suppliers.find({
        where: { document: companyDocument },
        select: ['id'],
      });
      const supplierIds = supplierRows.map((row) => row.id);
      if (supplierIds.length) {
        const payableRows = await this.payables.find({
          where: { supplierId: In(supplierIds) },
        });
        for (const row of payableRows) {
          row.status = CashEntryStatus.CANCELLED;
          await this.payables.save(row);
          await this.payables.remove(row);
        }
      }
    }
  }

  async removeCompanyEmployee(companyId: string, employeeId: string) {
    const company = await this.corporateAccess.findCompanyById(companyId);
    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    const employees = await this.corporateEmployees.listEmployees(companyId);
    const employee = employees.find((item) => item.id === employeeId);
    if (!employee) {
      throw new NotFoundException('Colaborador não encontrado nesta empresa.');
    }

    await this.corporateEmployees.removeEmployee(companyId, employeeId);
    return { ok: true };
  }

  forceRemoveCompanyEmployee(companyId: string, employeeId: string) {
    return this.corporateEmployees.forceRemoveEmployeeFromCompany(companyId, employeeId);
  }

  async patchCompanyEmployee(
    companyId: string,
    employeeId: string,
    body: { cpf?: string | null },
  ) {
    const company = await this.corporateAccess.findCompanyById(companyId);
    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    if (body.cpf === undefined) {
      throw new BadRequestException('Informe o CPF para atualizar.');
    }

    const employee = await this.corporateEmployees.updateEmployeeCpf(
      companyId,
      employeeId,
      body.cpf,
    );
    return { employee };
  }

  listCompanyMonthlyStatements(companyId: string) {
    return this.corporateMonthlyStatements.listClosedStatements(companyId);
  }

  getCompanyMonthlyStatement(companyId: string, monthKey: string) {
    return this.corporateMonthlyStatements.getStatement(companyId, monthKey);
  }

  getCompanyMonthlyStatementEmployeeCheckIns(
    companyId: string,
    monthKey: string,
    employeeId: string,
  ) {
    return this.corporateEmployees.getEmployeeCheckInsForMonth(companyId, employeeId, monthKey);
  }

  createCompanyInvoiceCheckoutLink(companyId: string, monthKey: string) {
    return this.corporateInvoiceCheckout.createOrRefreshCheckoutLink(companyId, monthKey);
  }

  listCompanyMembershipFees(companyId: string) {
    return this.payerMembershipFees.listForCompany(companyId);
  }

  listNetworkMembershipFees(networkId: string) {
    const network = this.getNetworkOrThrow(networkId);
    return this.payerMembershipFees.listForPartnerNetwork(network.id);
  }

  async getCompanyEmployeeProfile(companyId: string, employeeId: string) {
    const company = await this.corporateAccess.findCompanyById(companyId);
    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    const employees = await this.corporateEmployees.listEmployees(companyId);
    const employee = employees.find((item) => item.id === employeeId);
    if (!employee) {
      throw new NotFoundException('Colaborador não encontrado nesta empresa.');
    }

    const store = loadStore();
    const linkedMember = findConnectMemberForPlatformUser(store, {
      id: employee.userId,
      name: employee.name,
      email: employee.email,
      cpf: employee.cpf ? normalizeCpf(employee.cpf) : null,
    });
    const holderKey = linkedMember?.holderKey ?? normalizeHolderKey(employee.name);
    const unitIds = store.units.map((unit) => unit.id);
    const client =
      getPartnerClientDetail(store, unitIds, holderKey, 'all') ??
      this.emptyClientProfile(employee.name, holderKey);

    if (!client.email && employee.email) client.email = employee.email;
    if (!client.cpf && employee.cpf) client.cpf = employee.cpf;
    if (!client.companyName) {
      client.companyName = company.tradeName || company.legalName;
    }

    const studentRecords = client.studentRecords.map((student) => ({
      ...student,
      unitName:
        store.units.find((unit) => unit.id === student.unitId)?.unitName?.trim() ||
        student.unitId,
    }));

    return {
      employee,
      company: {
        id: company.id,
        tradeName: company.tradeName,
        legalName: company.legalName,
      },
      appActivation: {
        employeeStatus: employee.status,
        activatedAt: employee.activatedAt,
        connectActive: Boolean(linkedMember?.active),
        connectUserId: linkedMember?.userId?.trim() || null,
        connectHolderEmail: linkedMember?.holderEmail?.trim() || null,
        employeeUserId: employee.userId,
      },
      client: {
        ...client,
        studentRecords,
      },
    };
  }

  async getCompanyUsageOverview(companyId: string) {
    const company = await this.corporateAccess.findCompanyById(companyId);
    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    const employees = await this.corporateEmployees.listEmployees(companyId);
    const store = loadStore();
    const unitIds = store.units.map((unit) => unit.id);

    let totalCheckIns = 0;
    let checkInsThisMonth = 0;
    let dailyPassesTotal = 0;
    let dailyPassesThisMonth = 0;
    let employeesWithUsage = 0;

    const rows = employees.map((employee) => {
      const linkedMember = findConnectMemberForPlatformUser(store, {
        id: employee.userId,
        name: employee.name,
        email: employee.email,
        cpf: employee.cpf ? normalizeCpf(employee.cpf) : null,
      });
      const holderKey = linkedMember?.holderKey ?? normalizeHolderKey(employee.name);
      const client =
        getPartnerClientDetail(store, unitIds, holderKey, 'all') ??
        this.emptyClientProfile(employee.name, holderKey);

      const empTotal = client.totalCheckIns ?? 0;
      const empMonth = client.checkInsThisMonth ?? 0;
      const empDaily = client.dailyPassesTotal ?? 0;
      totalCheckIns += empTotal;
      checkInsThisMonth += empMonth;
      dailyPassesTotal += client.dailyPassesTotal ?? 0;
      dailyPassesThisMonth += client.dailyPassesThisMonth ?? 0;
      if (empTotal > 0 || empDaily > 0) {
        employeesWithUsage += 1;
      }

      return {
        id: employee.id,
        name: employee.name,
        email: employee.email,
        status: employee.status,
        totalCheckIns: empTotal,
        checkInsThisMonth: empMonth,
        dailyPassesTotal: client.dailyPassesTotal ?? 0,
        dailyPassesThisMonth: client.dailyPassesThisMonth ?? 0,
        lastVisit: client.lastVisit ?? null,
        connectActive: Boolean(linkedMember?.active),
      };
    });

    rows.sort((left, right) => left.name.localeCompare(right.name, 'pt-BR'));

    return {
      totals: {
        employees: employees.length,
        employeesWithUsage,
        totalCheckIns,
        checkInsThisMonth,
        dailyPassesTotal,
        dailyPassesThisMonth,
      },
      employees: rows,
    };
  }

  private emptyClientProfile(name: string, holderKey: string): PartnerClientDetail {
    return {
      holderKey,
      name: name.trim(),
      isPrimaryMember: false,
      totalCheckIns: 0,
      checkInsThisMonth: 0,
      dailyPassesTotal: 0,
      dailyPassesThisMonth: 0,
      relationship: 'visitor',
      checkIns: [],
      primaryHistory: { changes: [] },
      studentRecords: [],
    };
  }

  private async buildCompanyDeletionMetaForCompany(company: Company) {
    const { receivableCount, payableCount } = await this.financeCountsForCompany(company);
    const paidInvoiceTotal = await this.paidInvoiceTotalForCompany(company.id);
    return buildCompanyDeletionMeta({
      paidInvoiceTotal,
      receivableCount,
      payableCount,
    });
  }

  private async paidInvoiceTotalForCompany(companyId: string): Promise<number> {
    const map = await this.paidInvoiceTotalsByCompanyIds([companyId]);
    return map.get(companyId) ?? 0;
  }

  private async financeCountsForCompany(
    company: Company,
  ): Promise<{ receivableCount: number; payableCount: number }> {
    const activeEntries = { status: Not(CashEntryStatus.CANCELLED) };

    const receivableCount = await this.receivables.count({
      where: {
        payerKind: 'company',
        payerRefId: company.id,
        ...activeEntries,
      },
    });

    let payableCount = 0;
    const companyDocument = company.cnpj?.replace(/\D/g, '') ?? '';
    if (companyDocument) {
      const supplierRows = await this.suppliers.find({
        where: { document: companyDocument },
        select: ['id'],
      });
      const supplierIds = supplierRows.map((row) => row.id);
      if (supplierIds.length) {
        payableCount = await this.payables.count({
          where: {
            supplierId: In(supplierIds),
            ...activeEntries,
          },
        });
      }
    }

    return { receivableCount, payableCount };
  }

  private async receivableCountsByCompanyIds(companyIds: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!companyIds.length) return map;

    const rows = await this.receivables
      .createQueryBuilder('r')
      .select('r.payerRefId', 'companyId')
      .addSelect('COUNT(*)', 'cnt')
      .where('r.payerKind = :payerKind', { payerKind: 'company' })
      .andWhere('r.payerRefId IN (:...companyIds)', { companyIds })
      .andWhere('r.status != :cancelled', { cancelled: CashEntryStatus.CANCELLED })
      .groupBy('r.payerRefId')
      .getRawMany<{ companyId: string; cnt: string }>();

    for (const row of rows) {
      map.set(row.companyId, Number(row.cnt) || 0);
    }
    return map;
  }

  private async payableCountsByCompanyCnpj(companies: Company[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    const documentToCompanyId = new Map<string, string>();

    for (const company of companies) {
      const document = company.cnpj?.replace(/\D/g, '') ?? '';
      if (!document) continue;
      documentToCompanyId.set(document, company.id);
    }

    const documents = [...documentToCompanyId.keys()];
    if (!documents.length) return map;

    const supplierRows = await this.suppliers.find({
      where: { document: In(documents) },
      select: ['id', 'document'],
    });
    if (!supplierRows.length) return map;

    const supplierIdToCompanyId = new Map<string, string>();
    for (const supplier of supplierRows) {
      const document = supplier.document?.replace(/\D/g, '') ?? '';
      const companyId = documentToCompanyId.get(document);
      if (companyId) supplierIdToCompanyId.set(supplier.id, companyId);
    }

    const supplierIds = supplierRows.map((row) => row.id);
    const payables = await this.payables
      .createQueryBuilder('p')
      .select('p.supplierId', 'supplierId')
      .addSelect('COUNT(*)', 'cnt')
      .where('p.supplierId IN (:...supplierIds)', { supplierIds })
      .andWhere('p.status != :cancelled', { cancelled: CashEntryStatus.CANCELLED })
      .groupBy('p.supplierId')
      .getRawMany<{ supplierId: string; cnt: string }>();

    for (const row of payables) {
      const companyId = supplierIdToCompanyId.get(row.supplierId);
      if (!companyId) continue;
      const count = Number(row.cnt) || 0;
      map.set(companyId, (map.get(companyId) ?? 0) + count);
    }
    return map;
  }

  private async paidInvoiceTotalsByCompanyIds(companyIds: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!companyIds.length) return map;

    const rows = await this.companyInvoices
      .createQueryBuilder('inv')
      .select('inv.companyId', 'companyId')
      .addSelect('SUM(inv.totalAmount)', 'total')
      .where('inv.companyId IN (:...companyIds)', { companyIds })
      .andWhere('inv.paidAt IS NOT NULL')
      .andWhere('inv.totalAmount > 0')
      .groupBy('inv.companyId')
      .getRawMany<{ companyId: string; total: string }>();

    for (const row of rows) {
      const companyId =
        row.companyId ??
        (row as { inv_companyId?: string }).inv_companyId ??
        (row as { inv_company_id?: string }).inv_company_id;
      const total = Math.round(Number(row.total) * 100) / 100;
      if (companyId && total > 0) map.set(companyId, total);
    }
    return map;
  }

}

function normalizeConnectPlans(plans: ConnectPlan[]): ConnectPlan[] {
  if (!plans.length) {
    throw new BadRequestException('Informe ao menos um plano.');
  }

  const seen = new Set<string>();
  return plans.map((plan, index) => {
    const id = plan.id?.trim();
    const name = plan.name?.trim();
    if (!id || !/^connect-[a-z0-9-]+$/.test(id)) {
      throw new BadRequestException(
        `ID inválido no plano "${name || `#${index + 1}`}". Use o formato connect-nome.`,
      );
    }
    if (seen.has(id)) {
      throw new BadRequestException(`ID duplicado: ${id}`);
    }
    seen.add(id);
    if (!name) {
      throw new BadRequestException(`Informe o nome do plano ${id}.`);
    }
    const price = Number(plan.pricePerMonth);
    if (!Number.isFinite(price) || price < 0) {
      throw new BadRequestException(`Preço inválido no plano ${name}.`);
    }

    return {
      id,
      name,
      pricePerMonth: Math.round(price * 100) / 100,
      tierIndex: index,
      description: plan.description?.trim() ?? '',
    };
  });
}
