import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ADMIN_MANUAL_ASSOCIATE_SOURCE } from '../partner/associate-meta';
import { findUnitForAcafCnpj, unitIdForAcafCnpj } from '../partner/acaf-associate-cnpj';
import { buildNewUnit, emptyMonthlyPayout } from '../partner/unitFactory';
import { loadStore, updateStore } from '../partner/store';
import { normalizeWeeklySchedule } from '../partner/weeklySchedule';
import { currentMonthLabelBr } from '../partner/payoutMonth';
import type { AcafAssociateMeta, AdminNetwork, ApiStore, GymUnit } from '../partner/types';
import { emptyNetworkSocialContacts } from '../partner/types';
import { normalizeCnpj } from '../users/person.utils';
import { PartnerAccessService } from '../platform-users/partner-access.service';
import { PartnerStorePersistenceService } from '../partner/partner-store-persistence.service';
import { UnitCoordinatesService } from '../partner/unit-coordinates.service';
import { AssociationMemberConsultClient } from './association-member-consult.client';
import { DEFAULT_MEMBER_CONSULT_API_BASE_URL } from './association-member-consult.constants';
import {
  applyNotFoundListed,
  isUnitProtectedForMemberSync,
  mergeMemberConsultIntoUnit,
} from './association-member-consult.merge';
import type { MemberConsultApiTrace } from './association-member-consult.client';
import type {
  MemberConsultAutoSyncLastSummary,
  MemberConsultApiTraceDto,
  MemberConsultFoundResponse,
  MemberConsultSyncRowResult,
  MemberConsultSyncSummary,
} from './association-member-consult.types';
import { Association } from './association.entity';
import { AssociationsService } from './associations.service';

const RATE_LIMIT_MS = 250;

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
    private readonly partnerStore: PartnerStorePersistenceService,
    private readonly unitCoordinates: UnitCoordinatesService,
  ) {}

  private requireConsultConfig(row: Association): { baseUrl: string; apiKey: string } {
    const apiKey = row.memberConsultApiKey?.trim();
    if (!apiKey) {
      throw new BadRequestException('Configure a chave de consulta de associados na associação.');
    }
    const baseUrl = row.memberConsultApiBaseUrl?.trim() || DEFAULT_MEMBER_CONSULT_API_BASE_URL;
    return { baseUrl, apiKey };
  }

  async testConnection(associationId: string, rawCnpj: string) {
    const row = await this.associations.getById(associationId);
    if (!row) throw new NotFoundException('Associação não encontrada.');
    const { baseUrl, apiKey } = this.requireConsultConfig(row);
    const { data, trace } = await this.client.consultWithTrace(baseUrl, apiKey, rawCnpj);
    return {
      ok: true,
      encontrado: data.encontrado === true,
      status: data.encontrado ? data.status : null,
      razaoSocial: data.encontrado ? data.razao_social : null,
      nomeFantasia: data.encontrado ? data.nome_fantasia : null,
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
    } = {},
  ): Promise<MemberConsultSyncSummary> {
    const row = await this.associations.getById(associationId);
    if (!row) throw new NotFoundException('Associação não encontrada.');
    const { baseUrl, apiKey } = this.requireConsultConfig(row);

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
      await sleep(RATE_LIMIT_MS);

      let consultResult: Awaited<ReturnType<AssociationMemberConsultClient['consultWithTrace']>>;
      try {
        consultResult = await this.client.consultWithTrace(baseUrl, apiKey, cnpj);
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

      const hasPartnerUser = await hasPartnerUserForUnit(unit);
      const isProtected = isUnitProtectedForMemberSync(unit, hasPartnerUser);

      if (unit.acafAssociate?.externalSyncLocked) {
        skipped += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          protected: true,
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
              protected: isProtected,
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
              protected: isProtected,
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
            protected: isProtected,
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
        protected: isProtected,
        syncedAt,
      });

      if (merge.action === 'no_change') {
        if (!dryRun) {
          await this.persistUnit(unit.id, merge.nextUnit);
        }
        unchanged += 1;
        rows.push({
          cnpj,
          unitId: unit.id,
          unitName: unit.unitName,
          protected: isProtected,
          action: 'no_change',
          apiTrace,
          changes: [],
        });
        continue;
      }

      if (!dryRun) {
        await this.persistUnit(unit.id, merge.nextUnit);
      }
      updated += 1;
      rows.push({
        cnpj,
        unitId: unit.id,
        unitName: unit.unitName,
        protected: isProtected,
        action: merge.action,
        apiTrace,
        changes: merge.changes,
      });
    }

    if (createMissing && options.cnpjs?.length) {
      for (const raw of options.cnpjs) {
        const cnpj = normalizeCnpj(raw);
        if (cnpj.length !== 14) continue;
        const existing = findUnitForAcafCnpj(loadStore(), cnpj);
        if (existing) continue;
        await sleep(RATE_LIMIT_MS);
        try {
          const extra = await this.client.consultWithTrace(baseUrl, apiKey, cnpj);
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
      },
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
    updateStore((draft) => {
      const idx = draft.units.findIndex((u) => u.id === unitId);
      if (idx >= 0) draft.units[idx] = merged;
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