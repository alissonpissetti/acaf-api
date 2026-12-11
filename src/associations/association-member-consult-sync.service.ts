import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ADMIN_MANUAL_ASSOCIATE_SOURCE } from '../partner/associate-meta';
import { findUnitForAcafCnpj, unitIdForAcafCnpj } from '../partner/acaf-associate-cnpj';
import { buildNewUnit, emptyMonthlyPayout } from '../partner/unitFactory';
import { mergeApiContactsIntoNetwork } from '../partner/network-partner-contacts.util';
import { loadStore, updateStore } from '../partner/store';
import { normalizeWeeklySchedule } from '../partner/weeklySchedule';
import { currentMonthLabelBr } from '../partner/payoutMonth';
import type { AcafAssociateMeta, AdminNetwork, ApiStore, GymUnit } from '../partner/types';
import { emptyNetworkSocialContacts } from '../partner/types';
import { normalizeCnpj } from '../users/person.utils';
import { PartnerOnboardingService } from '../partner-auth/partner-onboarding.service';
import { PartnerAccessService } from '../platform-users/partner-access.service';
import { PartnerStorePersistenceService } from '../partner/partner-store-persistence.service';
import { UnitCoordinatesService } from '../partner/unit-coordinates.service';
import {
  API_LIST_LIMIT,
  AssociationMemberConsultClient,
  type MemberConsultListFilters,
} from './association-member-consult.client';
import { DEFAULT_MEMBER_CONSULT_API_BASE_URL } from './association-member-consult.constants';
import {
  applyNotFoundListed,
  buildCompareFieldsForNewApiEntry,
  buildMemberConsultCompareFields,
  memberApiContactsFromConsult,
  pickContactPhone,
  mergeMemberConsultIntoUnit,
  networkHasPartnerPortalAccess,
  syncRowCountsAsPendingUpdate,
  unitCompletedPartnerOnboarding,
} from './association-member-consult.merge';
import type { MemberConsultApiTrace } from './association-member-consult.client';
import type {
  MemberConsultAutoSyncLastSummary,
  MemberConsultApiTraceDto,
  MemberConsultFoundResponse,
  MemberConsultPortalAccess,
  MemberConsultSyncExcludedRow,
  MemberConsultSyncPreviewCounts,
  MemberConsultSyncRowResult,
  MemberConsultSyncSummary,
} from './association-member-consult.types';
import { Association } from './association.entity';
import { AssociationsService } from './associations.service';

const RATE_LIMIT_MS = 250;
const TZ_SAO_PAULO = 'America/Sao_Paulo';

function saoPauloDateKey(date = new Date()): string {
  return date.toLocaleDateString('en-CA', { timeZone: TZ_SAO_PAULO });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function slugifyTradeNameForNetworkId(tradeName: string, legalName: string): string {
  const base = (tradeName.trim() || legalName.trim()).toLowerCase();
  let slug = base
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 48);
  if (!slug) slug = 'grupo';
  return slug;
}

function ensureConsultGroupNetwork(
  store: ApiStore,
  tradeName: string,
  legalName: string,
): string {
  const displayName = tradeName.trim() || legalName.trim() || 'Associado ACAF';
  const baseId = `net_acaf_grp_${slugifyTradeNameForNetworkId(tradeName, legalName)}`;
  let id = baseId;
  let suffix = 0;
  while (true) {
    const existing = store.networks.find((item) => item.id === id);
    if (!existing) break;
    if (existing.name.trim() === displayName.trim()) {
      existing.name = displayName;
      delete existing.cnpj;
      return existing.id;
    }
    suffix += 1;
    id = `${baseId}_${suffix}`;
  }
  const network: AdminNetwork = {
    id,
    name: displayName,
    logoUrl: null,
    social: emptyNetworkSocialContacts(),
    commercialOwnerUserId: null,
  };
  store.networks.push(network);
  return id;
}

function toTraceDto(trace: MemberConsultApiTrace): MemberConsultApiTraceDto {
  return { ...trace };
}

function withConsultCompare(
  row: MemberConsultSyncRowResult,
  unit: GymUnit,
  data: MemberConsultFoundResponse,
  changes: MemberConsultSyncRowResult['changes'],
  isProtected: boolean,
): MemberConsultSyncRowResult {
  return {
    ...row,
    compareFields: buildMemberConsultCompareFields(unit, data, changes, isProtected),
  };
}

function unitManualSyncLocked(unit: GymUnit): boolean {
  const meta = unit.acafAssociate;
  return Boolean(meta?.externalSyncLocked || meta?.externalMemberApi?.syncLocked);
}

function rowSyncMeta(
  unit: GymUnit | null,
  portalAccess?: MemberConsultPortalAccess,
): Pick<MemberConsultSyncRowResult, 'protected' | 'syncLocked' | 'portalAccess'> {
  const locked = unit ? unitManualSyncLocked(unit) : false;
  const eligiblePortal =
    portalAccess && portalAccess !== 'with_access' ? portalAccess : undefined;
  return {
    protected: locked,
    syncLocked: locked,
    portalAccess: eligiblePortal,
  };
}

function buildPreviewCounts(rows: MemberConsultSyncRowResult[]): MemberConsultSyncPreviewCounts {
  return {
    totalRows: rows.length,
    withChanges: rows.filter((r) => {
      if (r.action === 'fill_empty' || r.action === 'would_create' || r.action === 'created') {
        return true;
      }
      if (r.action === 'status_only') return r.changes.length > 0;
      if (r.action === 'catalog_only_api_detail') {
        return (r.compareFields ?? []).some((f) => f.status === 'will_fill' || f.status === 'empty_movly');
      }
      return false;
    }).length,
    noChange: rows.filter((r) => r.action === 'no_change').length,
    newApi: rows.filter((r) => r.compareStatus === 'only_api').length,
    errors: rows.filter((r) => r.action === 'api_error').length,
  };
}

function unitsForAssociation(store: ApiStore, associationId: string, slug: string): GymUnit[] {
  return store.units.filter((unit) => {
    const meta = unit.acafAssociate;
    if (!meta?.cnpj) return false;
    if (meta.associationId) return meta.associationId === associationId;
    return slug === 'acaf';
  });
}

@Injectable()
export class AssociationMemberConsultSyncService {
  constructor(
    private readonly associations: AssociationsService,
    private readonly client: AssociationMemberConsultClient,
    private readonly partnerAccess: PartnerAccessService,
    private readonly partnerOnboarding: PartnerOnboardingService,
    private readonly partnerStore: PartnerStorePersistenceService,
    private readonly unitCoordinates: UnitCoordinatesService,
    private readonly config: ConfigService,
  ) {}

  private requireConsultConfig(row: Association): { baseUrl: string; apiKey: string } {
    const apiKey = row.memberConsultApiKey?.trim();
    if (!apiKey) {
      throw new BadRequestException('Configure a chave de consulta de associados na associação.');
    }
    const baseUrl = row.memberConsultApiBaseUrl?.trim() || DEFAULT_MEMBER_CONSULT_API_BASE_URL;
    return { baseUrl, apiKey };
  }

  private consultExtraHeaders(): Record<string, string> {
    const bypass = this.config.get<string>('ASSOCIATION_MEMBER_CONSULT_VERCEL_PROTECTION_BYPASS')?.trim();
    return bypass ? { 'x-vercel-protection-bypass': bypass } : {};
  }

  async testConnection(associationId: string, rawCnpj: string) {
    const row = await this.associations.getById(associationId);
    if (!row) throw new NotFoundException('Associação não encontrada.');
    const { baseUrl, apiKey } = this.requireConsultConfig(row);
    const { data, trace } = await this.client.consultWithTrace(
      baseUrl,
      apiKey,
      rawCnpj,
      this.consultExtraHeaders(),
    );
    return {
      ok: true,
      encontrado: data.encontrado === true,
      status: data.encontrado ? data.status : null,
      razaoSocial: data.encontrado ? data.razao_social : null,
      nomeFantasia: data.encontrado ? data.nome_fantasia : null,
      /** Payload normalizado (telefones, endereço, etc.) — mesmo corpo útil da API ACAF. */
      remote: data,
      apiTrace: toTraceDto(trace),
    };
  }

  async consultOne(associationId: string, rawCnpj: string) {
    const row = await this.associations.getById(associationId);
    if (!row) throw new NotFoundException('Associação não encontrada.');
    const { baseUrl, apiKey } = this.requireConsultConfig(row);
    return this.client.consult(baseUrl, apiKey, rawCnpj);
  }

  async sync(
    associationId: string,
    options: {
      dryRun?: boolean;
      cnpjs?: string[];
      createMissing?: boolean;
      deactivateNotFound?: boolean;
      catalogCompare?: boolean;
      listStatus?: boolean;
      listDesde?: string;
    } = {},
  ): Promise<MemberConsultSyncSummary> {
    const row = await this.associations.getById(associationId);
    if (!row) throw new NotFoundException('Associação não encontrada.');
    const { baseUrl, apiKey } = this.requireConsultConfig(row);

    if (options.catalogCompare === true && !options.cnpjs?.length) {
      return this.syncWithCatalogCompare(associationId, row, { baseUrl, apiKey }, options);
    }

    const dryRun = options.dryRun !== false;
    const createMissing = options.createMissing === true;
    const deactivateNotFound = options.deactivateNotFound === true;
    const syncedAt = new Date().toISOString();

    await this.partnerStore.whenReady();
    const store = loadStore();

    let targets = unitsForAssociation(store, associationId, row.slug);
    if (options.cnpjs?.length) {
      const set = new Set(options.cnpjs.map((c) => normalizeCnpj(c)).filter((c) => c.length === 14));
      targets = targets.filter((u) => set.has(u.acafAssociate!.cnpj));
      for (const cnpj of set) {
        if (!targets.some((u) => u.acafAssociate?.cnpj === cnpj)) {
          const found = findUnitForAcafCnpj(store, cnpj);
          if (found) targets.push(found);
        }
      }
    }

    const rows: MemberConsultSyncRowResult[] = [];
    let updated = 0;
    let unchanged = 0;
    let skipped = 0;
    let errors = 0;
    let wouldCreate = 0;
    let created = 0;
    let apiFound = 0;
    let apiNotFound = 0;
    let skippedOnboarding = 0;

    const networkPartnerCache = new Map<string, boolean>();

    const hasPartnerUserForUnit = async (unit: GymUnit): Promise<boolean> => {
      const cached = networkPartnerCache.get(unit.networkId);
      if (cached !== undefined) return cached;
      const storeSnap = loadStore();
      const unitIds = storeSnap.units
        .filter((u) => u.networkId === unit.networkId)
        .map((u) => u.id);
      const count = await this.partnerAccess.countLinkedUsersForUnits(unitIds);
      const value = count > 0;
      networkPartnerCache.set(unit.networkId, value);
      return value;
    };

    for (const unit of targets) {
      const cnpj = unit.acafAssociate!.cnpj;
      if (unitCompletedPartnerOnboarding(await hasPartnerUserForUnit(unit))) {
        skippedOnboarding += 1;
        continue;
      }
      await sleep(RATE_LIMIT_MS);

      let consultResult: Awaited<ReturnType<AssociationMemberConsultClient['consultWithTrace']>>;
      try {
        consultResult = await this.client.consultWithTrace(
          baseUrl,
          apiKey,
          cnpj,
          this.consultExtraHeaders(),
        );
      } catch (err) {
        errors += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          protected: false,
          action: 'api_error',
          error: err instanceof Error ? err.message : 'Erro na consulta',
          changes: [],
        });
        continue;
      }
      const apiResult = consultResult.data;
      const apiTrace = toTraceDto(consultResult.trace);
      if (apiResult.encontrado) apiFound += 1;
      else apiNotFound += 1;

      const syncLocked = unitManualSyncLocked(unit);

      if (unit.acafAssociate?.externalSyncLocked) {
        skipped += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          protected: true,
          syncLocked: true,
          action: 'skipped_locked',
          apiTrace,
          changes: [],
        });
        continue;
      }

      if (apiResult.encontrado === false) {
        if (deactivateNotFound) {
          const patch = applyNotFoundListed(unit, syncedAt, true);
          if (patch && patch.changes.length) {
            if (!dryRun) {
              await this.persistUnit(unit.id, patch.nextUnit);
            }
            updated += 1;
            rows.push({
              cnpj,
              unitId: unit.id,
              unitName: unit.unitName,
              ...rowSyncMeta(unit),
              action: dryRun ? 'status_only' : 'status_only',
              apiTrace,
              changes: patch.changes,
            });
          } else {
            unchanged += 1;
            rows.push({
              cnpj,
              unitId: unit.id,
              unitName: unit.unitName,
              ...rowSyncMeta(unit),
              action: 'not_found_report',
              apiTrace,
              changes: [],
            });
          }
        } else {
          if (!dryRun) {
            const audit = applyNotFoundListed(unit, syncedAt, false);
            if (audit) await this.persistUnit(unit.id, audit.nextUnit);
          }
          unchanged += 1;
          rows.push({
            cnpj,
            unitId: unit.id,
            unitName: unit.unitName,
            ...rowSyncMeta(unit),
            action: 'not_found_report',
            apiTrace,
            error:
              apiTrace.cnpjQueried !== normalizeCnpj(cnpj)
                ? `CNPJ enviado (${apiTrace.cnpjQueried}) difere do cadastro (${normalizeCnpj(cnpj)}).`
                : undefined,
            changes: [],
          });
        }
        continue;
      }

      const merge = mergeMemberConsultIntoUnit({
        unit,
        data: apiResult as MemberConsultFoundResponse,
        protected: syncLocked,
        syncedAt,
      });

      if (merge.action === 'no_change') {
        if (!dryRun) {
          await this.persistUnit(unit.id, merge.nextUnit);
        }
        unchanged += 1;
        rows.push(
          withConsultCompare(
            {
              cnpj,
              unitId: unit.id,
              unitName: unit.unitName,
              ...rowSyncMeta(unit),
              action: 'no_change',
              apiTrace,
              changes: [],
            },
            unit,
            apiResult as MemberConsultFoundResponse,
            merge.changes,
            syncLocked,
          ),
        );
        continue;
      }

      if (!dryRun) {
        await this.persistUnit(unit.id, merge.nextUnit);
      }
      updated += 1;
      rows.push(
        withConsultCompare(
          {
            cnpj,
            unitId: unit.id,
            unitName: unit.unitName,
            ...rowSyncMeta(unit),
            action: merge.action,
            apiTrace,
            changes: merge.changes,
          },
          unit,
          apiResult as MemberConsultFoundResponse,
          merge.changes,
          syncLocked,
        ),
      );
    }

    if (createMissing && options.cnpjs?.length) {
      for (const raw of options.cnpjs) {
        const cnpj = normalizeCnpj(raw);
        if (cnpj.length !== 14) continue;
        const existing = findUnitForAcafCnpj(loadStore(), cnpj);
        if (existing) continue;
        await sleep(RATE_LIMIT_MS);
        try {
          const extra = await this.client.consultWithTrace(
            baseUrl,
            apiKey,
            cnpj,
            this.consultExtraHeaders(),
          );
          const apiResult = extra.data;
          const apiTrace = toTraceDto(extra.trace);
          if (!apiResult.encontrado) {
            apiNotFound += 1;
            rows.push({
              cnpj,
              unitId: null,
              unitName: null,
              protected: false,
              action: 'not_found_report',
              apiTrace,
              changes: [],
            });
            continue;
          }
          apiFound += 1;
          if (dryRun) {
            wouldCreate += 1;
            rows.push({
              cnpj,
              unitId: null,
              unitName: apiResult.nome_fantasia,
              protected: false,
              action: 'would_create',
              changes: [],
            });
          } else {
            await this.createUnitFromConsult(
              apiResult as MemberConsultFoundResponse,
              associationId,
              syncedAt,
            );
            created += 1;
            rows.push({
              cnpj,
              unitId: unitIdForAcafCnpj(cnpj),
              unitName: apiResult.nome_fantasia,
              protected: false,
              action: 'created',
              changes: [],
            });
          }
        } catch (err) {
          errors += 1;
          rows.push({
            cnpj,
            unitId: null,
            unitName: null,
            protected: false,
            action: 'api_error',
            error: err instanceof Error ? err.message : 'Erro',
            changes: [],
          });
        }
      }
    }

    return {
      dryRun,
      associationId,
      processed: rows.length,
      updated,
      unchanged,
      skipped,
      errors,
      wouldCreate,
      created,
      diagnostics: {
        apiBaseUrl: baseUrl,
        unitsScanned: targets.length,
        apiFound,
        apiNotFound,
        apiErrors: errors,
        skippedOnboarding,
      },
      previewCounts: buildPreviewCounts(rows),
      rows,
    };
  }

  private async syncWithCatalogCompare(
    associationId: string,
    row: Association,
    creds: { baseUrl: string; apiKey: string },
    options: {
      dryRun?: boolean;
      createMissing?: boolean;
      deactivateNotFound?: boolean;
      listStatus?: boolean;
      listDesde?: string;
    },
  ): Promise<MemberConsultSyncSummary> {
    const { baseUrl, apiKey } = creds;
    const dryRun = options.dryRun !== false;
    const createMissing = options.createMissing === true;
    const deactivateNotFound = options.deactivateNotFound === true;
    const syncedAt = new Date().toISOString();
    const listFilters: MemberConsultListFilters = {};
    if (options.listStatus === true || options.listStatus === false) {
      listFilters.status = options.listStatus;
    }
    if (options.listDesde?.trim()) {
      listFilters.desde = options.listDesde.trim();
    }

    const extraHeaders = this.consultExtraHeaders();
    const listResult = await this.client.listWithTrace(baseUrl, apiKey, listFilters, extraHeaders);

    await this.partnerStore.whenReady();
    const store = loadStore();
    const movlyUnits = unitsForAssociation(store, associationId, row.slug);

    const pendingInviteNetworkIds = await this.partnerOnboarding.networkIdsWithPendingInvite();
    const networkPartnerCache = new Map<string, boolean>();
    const hasPartnerUserForUnit = async (unit: GymUnit): Promise<boolean> => {
      const cached = networkPartnerCache.get(unit.networkId);
      if (cached !== undefined) return cached;
      const storeSnap = loadStore();
      const unitIds = storeSnap.units.filter((u) => u.networkId === unit.networkId).map((u) => u.id);
      const count = await this.partnerAccess.countLinkedUsersForUnits(unitIds);
      const value = count > 0;
      networkPartnerCache.set(unit.networkId, value);
      return value;
    };
    const portalAccessForUnit = async (unit: GymUnit): Promise<MemberConsultPortalAccess> => {
      if (networkHasPartnerPortalAccess(await hasPartnerUserForUnit(unit))) return 'with_access';
      if (pendingInviteNetworkIds.has(unit.networkId)) return 'invite_pending';
      return 'without_access';
    };

    let skippedOnboarding = 0;
    const onboardingSkippedUnitIds = new Set<string>();
    const excludedRows: MemberConsultSyncExcludedRow[] = [];
    for (const unit of movlyUnits) {
      if (unitCompletedPartnerOnboarding(await hasPartnerUserForUnit(unit))) {
        onboardingSkippedUnitIds.add(unit.id);
        skippedOnboarding += 1;
        excludedRows.push({
          cnpj: unit.acafAssociate!.cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          portalAccess: 'with_access',
        });
      }
    }
    const movlyUnitsInSync = movlyUnits.filter((u) => !onboardingSkippedUnitIds.has(u.id));
    const movlyByCnpj = new Map(
      movlyUnitsInSync
        .map((u) => [u.acafAssociate!.cnpj, u] as const)
        .filter(([c]) => c.length === 14),
    );

    const apiByCnpj = new Map<string, (typeof listResult.associados)[number]>();
    for (const item of listResult.associados) {
      if (item.cnpj.length === 14) apiByCnpj.set(item.cnpj, item);
    }

    const onlyMovlyCnpjs = [...movlyByCnpj.keys()].filter((c) => !apiByCnpj.has(c));
    const onlyApiCnpjs = [...apiByCnpj.keys()].filter((c) => !movlyByCnpj.has(c));
    const bothCnpjs = [...movlyByCnpj.keys()].filter((c) => apiByCnpj.has(c));

    const rows: MemberConsultSyncRowResult[] = [];
    let updated = 0;
    let unchanged = 0;
    let skipped = 0;
    let errors = 0;
    let wouldCreate = 0;
    let created = 0;
    let pendingUpdates = 0;

    for (const cnpj of onlyMovlyCnpjs) {
      const unit = movlyByCnpj.get(cnpj)!;
      const portalAccess = await portalAccessForUnit(unit);
      const meta = rowSyncMeta(unit, portalAccess);

      if (unit.acafAssociate?.externalSyncLocked) {
        skipped += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          ...meta,
          compareStatus: 'only_movly',
          action: 'skipped_locked',
          changes: [],
        });
        continue;
      }

      if (deactivateNotFound) {
        const patch = applyNotFoundListed(unit, syncedAt, true);
        if (patch && patch.changes.length) {
          if (!dryRun) await this.persistUnit(unit.id, patch.nextUnit);
          updated += 1;
          rows.push({
            cnpj,
            unitId: unit.id,
            unitName: unit.unitName,
            ...meta,
            compareStatus: 'only_movly',
            action: 'status_only',
            changes: patch.changes,
          });
        } else {
          unchanged += 1;
          rows.push({
            cnpj,
            unitId: unit.id,
            unitName: unit.unitName,
            ...meta,
            compareStatus: 'only_movly',
            action: 'not_found_report',
            changes: [],
          });
        }
      } else {
        if (!dryRun) {
          const audit = applyNotFoundListed(unit, syncedAt, false);
          if (audit) await this.persistUnit(unit.id, audit.nextUnit);
        }
        unchanged += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          ...meta,
          compareStatus: 'only_movly',
          action: 'not_found_report',
          changes: [],
        });
      }
    }

    for (const cnpj of onlyApiCnpjs) {
      const listed = apiByCnpj.get(cnpj)!;
      await sleep(RATE_LIMIT_MS);
      try {
        const extra = await this.client.consultWithTrace(baseUrl, apiKey, cnpj, extraHeaders);
        const apiResult = extra.data;
        const apiTrace = toTraceDto(extra.trace);
        if (!apiResult.encontrado) {
          errors += 1;
          rows.push({
            cnpj,
            unitId: null,
            unitName: listed.nome_fantasia || listed.razao_social,
            protected: false,
            compareStatus: 'only_api',
            action: 'api_error',
            apiTrace,
            error: 'CNPJ na listagem, mas consulta detalhada retornou não encontrado.',
            changes: [],
          });
          continue;
        }
        const data = apiResult as MemberConsultFoundResponse;
        const compareFields = buildCompareFieldsForNewApiEntry(data);
        if (createMissing) {
          if (dryRun) {
            wouldCreate += 1;
            rows.push({
              cnpj,
              unitId: null,
              unitName: data.nome_fantasia || listed.nome_fantasia,
              protected: false,
              compareStatus: 'only_api',
              action: 'would_create',
              apiTrace,
              compareFields,
              changes: [],
            });
          } else {
            await this.createUnitFromConsult(data, associationId, syncedAt);
            created += 1;
            rows.push({
              cnpj,
              unitId: unitIdForAcafCnpj(cnpj),
              unitName: data.nome_fantasia,
              protected: false,
              compareStatus: 'only_api',
              action: 'created',
              apiTrace,
              compareFields,
              changes: [],
            });
          }
        } else {
          rows.push({
            cnpj,
            unitId: null,
            unitName: data.nome_fantasia || listed.nome_fantasia || listed.razao_social,
            protected: false,
            compareStatus: 'only_api',
            action: 'catalog_only_api_detail',
            apiTrace,
            compareFields,
            changes: [],
          });
        }
      } catch (err) {
        errors += 1;
        rows.push({
          cnpj,
          unitId: null,
          unitName: listed.nome_fantasia || listed.razao_social,
          protected: false,
          compareStatus: 'only_api',
          action: 'api_error',
          error: err instanceof Error ? err.message : 'Erro',
          changes: [],
        });
      }
    }

    for (const cnpj of bothCnpjs) {
      const unit = movlyByCnpj.get(cnpj)!;
      if (networkHasPartnerPortalAccess(await hasPartnerUserForUnit(unit))) {
        continue;
      }
      const portalAccess = await portalAccessForUnit(unit);
      const syncLocked = unitManualSyncLocked(unit);
      const meta = rowSyncMeta(unit, portalAccess);
      await sleep(RATE_LIMIT_MS);

      let consultResult: Awaited<ReturnType<AssociationMemberConsultClient['consultWithTrace']>>;
      try {
        consultResult = await this.client.consultWithTrace(baseUrl, apiKey, cnpj, extraHeaders);
      } catch (err) {
        errors += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          ...meta,
          compareStatus: 'in_both',
          action: 'api_error',
          error: err instanceof Error ? err.message : 'Erro na consulta',
          changes: [],
        });
        continue;
      }

      const apiResult = consultResult.data;
      const apiTrace = toTraceDto(consultResult.trace);

      if (unit.acafAssociate?.externalSyncLocked) {
        skipped += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          ...meta,
          compareStatus: 'in_both',
          action: 'skipped_locked',
          apiTrace,
          changes: [],
        });
        continue;
      }

      if (apiResult.encontrado === false) {
        unchanged += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          ...meta,
          compareStatus: 'in_both',
          action: 'not_found_report',
          apiTrace,
          error: 'Listado na API, mas consulta por CNPJ retornou não encontrado.',
          changes: [],
        });
        continue;
      }

      const merge = mergeMemberConsultIntoUnit({
        unit,
        data: apiResult as MemberConsultFoundResponse,
        protected: syncLocked,
        syncedAt,
      });

      const rowResult: MemberConsultSyncRowResult = {
        cnpj,
        unitId: unit.id,
        unitName: unit.unitName,
        ...meta,
        compareStatus: 'in_both',
        action: merge.action,
        apiTrace,
        changes: merge.changes,
      };

      if (syncRowCountsAsPendingUpdate(merge.action, merge.changes)) {
        pendingUpdates += 1;
      }

      const compared = withConsultCompare(
        rowResult,
        unit,
        apiResult as MemberConsultFoundResponse,
        merge.changes,
        syncLocked,
      );

      if (merge.action === 'no_change') {
        if (!dryRun) await this.persistUnit(unit.id, merge.nextUnit);
        unchanged += 1;
        rows.push({ ...compared, action: 'no_change', changes: [] });
        continue;
      }

      if (!dryRun) await this.persistUnit(unit.id, merge.nextUnit);
      updated += 1;
      rows.push(compared);
    }

    const catalogListDesde = options.listDesde?.trim() || saoPauloDateKey();
    await this.associations.recordMemberConsultCatalogListDesde(associationId, catalogListDesde);

    return {
      dryRun,
      associationId,
      processed: rows.length,
      updated,
      unchanged,
      skipped,
      errors,
      wouldCreate,
      created,
      catalogCompare: true,
      catalogListDesde,
      summary: {
        onlyMovly: onlyMovlyCnpjs.length,
        onlyApi: onlyApiCnpjs.length,
        inBoth: bothCnpjs.length,
        pendingUpdates,
        skippedOnboarding,
      },
      diagnostics: {
        apiBaseUrl: baseUrl,
        unitsScanned: movlyUnits.length,
        apiFound: bothCnpjs.length + onlyApiCnpjs.length,
        apiNotFound: onlyMovlyCnpjs.length,
        apiErrors: errors,
        skippedOnboarding,
        apiListTotal: listResult.associados.length,
        apiListLimited: listResult.associados.length >= API_LIST_LIMIT,
        catalogListRequestUrl: listResult.trace.requestUrl,
        catalogListHttpStatus: listResult.trace.httpStatus,
        catalogListResponseJson: listResult.trace.responseJson,
      },
      excludedRows,
      previewCounts: buildPreviewCounts(rows),
      rows,
    };
  }

  async runNightlyForAssociation(association: Association): Promise<MemberConsultAutoSyncLastSummary> {
    const dayKey = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const summary = await this.sync(association.id, {
      dryRun: false,
      createMissing: false,
      deactivateNotFound: false,
    });
    const payload: MemberConsultAutoSyncLastSummary = {
      dayKey,
      finishedAt: new Date().toISOString(),
      processed: summary.processed,
      updated: summary.updated,
      errors: summary.errors,
      errorSamples: summary.rows
        .filter((r) => r.action === 'api_error')
        .map((r) => `${r.cnpj}: ${r.error ?? 'erro'}`)
        .slice(0, 5),
    };
    await this.associations.recordAutoSyncRun(association.id, payload);
    return payload;
  }

  private async persistUnit(unitId: string, nextUnit: GymUnit) {
    const store = loadStore();
    const before = store.units.find((u) => u.id === unitId);
    if (!before) return;
    let merged = await this.unitCoordinates.applyIfNeeded(before, nextUnit);
    const apiContacts = merged.acafAssociate?.memberApiContacts;
    updateStore((draft) => {
      const idx = draft.units.findIndex((u) => u.id === unitId);
      if (idx >= 0) draft.units[idx] = merged;
      if (apiContacts?.length) {
        const network = draft.networks.find((n) => n.id === merged.networkId);
        if (network) {
          network.partnerContacts = mergeApiContactsIntoNetwork(network.partnerContacts, apiContacts);
        }
      }
    });
  }

  private async createUnitFromConsult(
    data: MemberConsultFoundResponse,
    associationId: string,
    syncedAt: string,
  ) {
    const cnpj = normalizeCnpj(data.cnpj);
    const addr = data.endereco ?? {};
    const meta: AcafAssociateMeta = {
      associationId,
      cnpj,
      legalName: data.razao_social?.trim() || data.nome_fantasia?.trim() || '',
      association: 'ACAF',
      signedAt: syncedAt.slice(0, 10),
      contactEmail: '',
      contactPhone: pickContactPhone(data),
      memberApiContacts: memberApiContactsFromConsult(data),
      importSource: ADMIN_MANUAL_ASSOCIATE_SOURCE,
      importedAt: syncedAt,
      listed: data.status === true,
      externalMemberApi: {
        lastSyncedAt: syncedAt,
        lastRemoteFound: true,
        lastRemoteStatus: data.status === true,
      },
    };

    const storeSnapshot = loadStore();
    const networkId = ensureConsultGroupNetwork(storeSnapshot, data.nome_fantasia, data.razao_social);
    let unit = buildNewUnit(storeSnapshot, {
      networkId,
      unitName: data.nome_fantasia?.trim() || meta.legalName,
      zip: addr.cep ?? undefined,
      address: addr.rua ?? undefined,
      number: addr.numero ?? undefined,
      complement: addr.complemento ?? undefined,
      neighborhood: addr.bairro?.trim() || '—',
      city: addr.cidade?.trim() || '—',
      state: addr.estado ?? undefined,
      weeklySchedule: normalizeWeeklySchedule(undefined),
      description: `${meta.legalName} · Associado ACAF.`,
    });
    unit.id = unitIdForAcafCnpj(cnpj);
    unit.networkId = networkId;
    unit.acafAssociate = meta;
    unit = await this.unitCoordinates.applyToUnit(unit);

    updateStore((store) => {
      const netId = ensureConsultGroupNetwork(store, data.nome_fantasia, data.razao_social);
      unit.networkId = netId;
      store.units.push(unit);
      const monthLabel = Object.values(store.payoutsByUnit)[0]?.monthLabel ?? currentMonthLabelBr();
      store.payoutsByUnit[unit.id] = emptyMonthlyPayout(monthLabel);
      store.payoutHistoryByUnit[unit.id] = [store.payoutsByUnit[unit.id]];
    });
  }
}