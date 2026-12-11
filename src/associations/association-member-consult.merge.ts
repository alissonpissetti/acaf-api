import type { AcafMemberApiContact, GymUnit, AcafAssociateMeta } from '../partner/types';
import type {
  MemberConsultFieldCompare,
  MemberConsultFieldCompareStatus,
  MemberConsultFoundResponse,
  MemberConsultSyncChange,
  MemberConsultSyncRowResult,
} from './association-member-consult.types';

function isBlank(value: string | null | undefined): boolean {
  return !String(value ?? '').trim();
}

/** Normaliza telefone BR para comparação (10–11 dígitos, sem DDI 55). */
export function normalizeBrPhoneDigits(raw: string | null | undefined): string {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.startsWith('55') && digits.length >= 12) {
    digits = digits.slice(2);
  }
  return digits.slice(0, 11);
}

export function brPhonesEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = normalizeBrPhoneDigits(a);
  const db = normalizeBrPhoneDigits(b);
  if (!da || !db) return da === db;
  const minLen = Math.min(da.length, db.length);
  if (minLen >= 8) {
    return da.slice(-minLen) === db.slice(-minLen);
  }
  return da === db;
}

/** Comparação de CEP e outros campos só numéricos (ignora máscara). */
export function normalizeDigitsOnly(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/\D/g, '');
}

export function digitsOnlyEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = normalizeDigitsOnly(a);
  const db = normalizeDigitsOnly(b);
  if (!da && !db) return true;
  if (!da || !db) return false;
  return da === db;
}

/** Remove sufixo «(Nome)» comum quando a ACAF coloca o contato no próprio campo telefone. */
export function sanitizeConsultTelefoneText(raw: string | null | undefined): string {
  let text = String(raw ?? '').trim();
  if (!text) return '';
  // Ex.: "(41) 99907-8482 (Fernando Amaral)" → "(41) 99907-8482"
  while (/\([^()]*\)\s*$/.test(text)) {
    text = text.replace(/\s*\([^()]*\)\s*$/g, '').trim();
  }
  return text;
}

export function memberApiContactsFromConsult(data: MemberConsultFoundResponse): AcafMemberApiContact[] {
  const phones = data.telefones ?? [];
  const out: AcafMemberApiContact[] = [];
  for (const row of phones) {
    const phoneDisplay = sanitizeConsultTelefoneText(row.telefone);
    const phone = normalizeBrPhoneDigits(phoneDisplay);
    if (phone.length < 10) continue;
    out.push({
      name: String(row.nome ?? '').trim(),
      role: String(row.cargo ?? '').trim(),
      phone,
      phoneDisplay: phoneDisplay || phone,
      visibleOnSite: row.visivel_site === true,
    });
  }
  return out;
}

export function pickContactPhone(data: MemberConsultFoundResponse): string | undefined {
  const phones = data.telefones ?? [];
  const visible = phones.find((p) => p.visivel_site && p.telefone?.trim());
  const first = phones.find((p) => p.telefone?.trim());
  const raw = sanitizeConsultTelefoneText((visible ?? first)?.telefone);
  if (!raw) return undefined;
  const normalized = normalizeBrPhoneDigits(raw);
  return normalized.length >= 10 ? normalized : undefined;
}

export function rowHasGapFillingUpdates(changes: MemberConsultSyncChange[]): boolean {
  return changes.some((c) => c.field !== 'acafAssociate.listed' && c.from !== c.to);
}

export function syncRowCountsAsPendingUpdate(
  action: MemberConsultSyncRowResult['action'],
  changes: MemberConsultSyncChange[],
): boolean {
  if (action === 'fill_empty') return true;
  if (action === 'status_only') {
    return (
      rowHasGapFillingUpdates(changes) ||
      changes.some((c) => c.field === 'acafAssociate.listed' && c.from !== c.to)
    );
  }
  return false;
}

export type UnitProtectionReason = 'sync_locked' | 'partner_portal_access';

/**
 * Mesmo critério do badge «Com acesso» em Parceiros (`hasPartnerUser` / `partnerUserCount` na rede).
 * Convite pendente e sem acesso não são protegidos pela sincronização ACAF.
 */
export function networkHasPartnerPortalAccess(hasPartnerUser: boolean): boolean {
  return hasPartnerUser;
}

export function unitProtectionReasons(
  unit: GymUnit,
  hasPartnerUser: boolean,
): UnitProtectionReason[] {
  const meta = unit.acafAssociate;
  const reasons: UnitProtectionReason[] = [];
  if (meta?.externalSyncLocked || meta?.externalMemberApi?.syncLocked) reasons.push('sync_locked');
  if (networkHasPartnerPortalAccess(hasPartnerUser)) reasons.push('partner_portal_access');
  return reasons;
}

/** Dados operacionais da unidade não são alterados (bloqueio manual ou «Com acesso»). */
export function isUnitProtectedForMemberSync(unit: GymUnit, hasPartnerUser: boolean): boolean {
  return unitProtectionReasons(unit, hasPartnerUser).length > 0;
}

/** «Com acesso» — unidade fica fora da sincronização ACAF (prévia e apply). */
export function unitCompletedPartnerOnboarding(hasPartnerUser: boolean): boolean {
  return networkHasPartnerPortalAccess(hasPartnerUser);
}

export function buildEmptyUnitForApiOnlyCompare(
  data: MemberConsultFoundResponse,
): GymUnit {
  const cnpj = data.cnpj.replace(/\D/g, '');
  return {
    id: '',
    networkId: '',
    unitName: '',
    neighborhood: '',
    city: '',
    openHours: '',
    description: '',
    modalities: [],
    dailyPassPrice: 0,
    dailyPassActive: false,
    dailyPassNotes: '',
    dailyPassModalities: [],
    planSpecs: [],
    heroPhotoDataUrl: null,
    galleryPhotoDataUrls: [],
    acafAssociate: {
      cnpj,
      legalName: '',
      association: '',
      signedAt: '',
      contactEmail: '',
      importSource: 'admin_manual',
      importedAt: '',
    },
  };
}

export function buildCompareFieldsForNewApiEntry(data: MemberConsultFoundResponse): MemberConsultFieldCompare[] {
  const empty = buildEmptyUnitForApiOnlyCompare(data);
  const hypothetical = mergeMemberConsultIntoUnit({
    unit: empty,
    data,
    protected: false,
    syncedAt: new Date().toISOString(),
  });
  return buildMemberConsultCompareFields(empty, data, hypothetical.changes, false);
}

function pushChange(
  changes: MemberConsultSyncChange[],
  field: string,
  from: string | boolean | null,
  to: string | boolean | null,
) {
  if (from === to) return;
  changes.push({ field, from, to });
}

function mergeAuditMeta(
  meta: AcafAssociateMeta | undefined,
  data: MemberConsultFoundResponse,
  syncedAt: string,
): AcafAssociateMeta['externalMemberApi'] {
  return {
    ...(meta?.externalMemberApi ?? {}),
    lastSyncedAt: syncedAt,
    lastRemoteFound: true,
    lastRemoteStatus: data.status === true,
  };
}

export type MemberConsultMergeInput = {
  unit: GymUnit;
  data: MemberConsultFoundResponse;
  protected: boolean;
  syncedAt: string;
  deactivateNotFound?: boolean;
};

export type MemberConsultMergeResult = {
  nextUnit: GymUnit;
  changes: MemberConsultSyncChange[];
  action: 'no_change' | 'status_only' | 'fill_empty';
};

function fieldStatus(
  movlyRaw: string | null | undefined,
  apiRaw: string | null | undefined,
  changeField: string,
  changes: MemberConsultSyncChange[],
  opts: { protected: boolean; phoneCompare?: boolean; digitsCompare?: boolean },
): MemberConsultFieldCompareStatus {
  const movly = String(movlyRaw ?? '').trim() || null;
  const api = String(apiRaw ?? '').trim() || null;
  const willFill = changes.some((c) => c.field === changeField && c.from !== c.to);

  if (willFill) return 'will_fill';
  if (opts.protected && !movly && api) return 'blocked'; // bloqueio manual (syncLocked)
  if (!movly && !api) return 'empty_both';
  if (!movly && api) return 'empty_movly';
  if (movly && !api) return 'diff';
  if (opts.phoneCompare) {
    return brPhonesEqual(movly, api) ? 'match' : 'diff';
  }
  if (opts.digitsCompare) {
    return digitsOnlyEqual(movly, api) ? 'match' : 'diff';
  }
  return movly === api ? 'match' : 'diff';
}

export function buildMemberConsultCompareFields(
  unit: GymUnit,
  data: MemberConsultFoundResponse,
  changes: MemberConsultSyncChange[],
  isProtected: boolean,
): MemberConsultFieldCompare[] {
  const meta = unit.acafAssociate;
  const addr = data.endereco ?? {};
  const pickedPhone = pickContactPhone(data);
  const rows: Array<
    Omit<MemberConsultFieldCompare, 'status'> & {
      changeField: string;
      phoneCompare?: boolean;
      digitsCompare?: boolean;
    }
  > = [
    {
      field: 'acafAssociate.contactPhone',
      changeField: 'acafAssociate.contactPhone',
      label: 'Telefone (contato)',
      movly: meta?.contactPhone ?? null,
      api: pickedPhone ?? null,
      phoneCompare: true,
    },
    {
      field: 'acafAssociate.contactEmail',
      changeField: 'acafAssociate.contactEmail',
      label: 'E-mail de contato',
      movly: meta?.contactEmail ?? null,
      api: null,
    },
    {
      field: 'unitName',
      changeField: 'unitName',
      label: 'Nome fantasia (unidade)',
      movly: unit.unitName ?? null,
      api: data.nome_fantasia ?? null,
    },
    {
      field: 'acafAssociate.legalName',
      changeField: 'acafAssociate.legalName',
      label: 'Razão social',
      movly: meta?.legalName ?? null,
      api: data.razao_social ?? null,
    },
    {
      field: 'acafAssociate.listed',
      changeField: 'acafAssociate.listed',
      label: 'Ativo no catálogo',
      movly: meta?.listed === false ? 'Não' : 'Sim',
      api: data.status ? 'Sim' : 'Não',
    },
    {
      field: 'city',
      changeField: 'city',
      label: 'Cidade',
      movly: unit.city ?? null,
      api: addr.cidade ?? null,
    },
    {
      field: 'zip',
      changeField: 'zip',
      label: 'CEP',
      movly: unit.zip ?? null,
      api: addr.cep ?? null,
      digitsCompare: true,
    },
  ];

  return rows.map(({ changeField, phoneCompare, digitsCompare, ...row }) => ({
    ...row,
    status: fieldStatus(row.movly, row.api, changeField, changes, {
      protected: isProtected,
      phoneCompare,
      digitsCompare,
    }),
  }));
}

export function mergeMemberConsultIntoUnit(input: MemberConsultMergeInput): MemberConsultMergeResult {
  const { unit, data, protected: isProtected, syncedAt } = input;
  const changes: MemberConsultSyncChange[] = [];
  const listed = data.status === true;
  const prevMeta = unit.acafAssociate;
  const prevListed = prevMeta?.listed !== false;

  pushChange(changes, 'acafAssociate.listed', prevListed, listed);

  let next: GymUnit = { ...unit };

  if (isProtected) {
    next = {
      ...next,
      acafAssociate: {
        ...(prevMeta ?? {
          cnpj: data.cnpj.replace(/\D/g, ''),
          legalName: data.razao_social ?? '',
          association: '',
          signedAt: syncedAt.slice(0, 10),
          contactEmail: '',
          importSource: 'admin_manual',
          importedAt: syncedAt,
        }),
        listed,
        externalMemberApi: mergeAuditMeta(prevMeta, data, syncedAt),
      },
    };
    const noEffective = prevListed === listed;
    return {
      nextUnit: next,
      changes: noEffective ? [] : changes,
      action: noEffective ? 'no_change' : 'status_only',
    };
  }

  const addr = data.endereco ?? {};
  const phone = pickContactPhone(data);
  const cnpjDigits = data.cnpj.replace(/\D/g, '');

  const fill = (field: keyof GymUnit, apiValue: string | undefined, changeField: string) => {
    if (isBlank(apiValue)) return;
    const current = String(next[field] ?? '').trim();
    if (current) return;
    const to = String(apiValue).trim();
    pushChange(changes, changeField, current || null, to);
    next = { ...next, [field]: to };
  };

  fill('unitName', data.nome_fantasia, 'unitName');
  fill('zip', addr.cep ?? undefined, 'zip');
  fill('address', addr.rua ?? undefined, 'address');
  fill('number', addr.numero ?? undefined, 'number');
  fill('neighborhood', addr.bairro ?? undefined, 'neighborhood');
  fill('city', addr.cidade ?? undefined, 'city');
  fill('state', addr.estado ?? undefined, 'state');
  if (isBlank(next.complement) && !isBlank(addr.complemento)) {
    const to = String(addr.complemento).trim();
    pushChange(changes, 'complement', null, to);
    next = { ...next, complement: to };
  }

  const metaBase: AcafAssociateMeta = {
    ...(prevMeta ?? {
      cnpj: cnpjDigits,
      legalName: data.razao_social ?? '',
      association: '',
      signedAt: syncedAt.slice(0, 10),
      contactEmail: '',
      importSource: 'admin_manual',
      importedAt: syncedAt,
    }),
    listed,
    externalMemberApi: mergeAuditMeta(prevMeta, data, syncedAt),
  };

  if (isBlank(metaBase.legalName) && data.razao_social?.trim()) {
    pushChange(changes, 'acafAssociate.legalName', metaBase.legalName || null, data.razao_social.trim());
    metaBase.legalName = data.razao_social.trim();
  }
  if (isBlank(metaBase.contactPhone) && phone) {
    pushChange(changes, 'acafAssociate.contactPhone', null, phone);
    metaBase.contactPhone = phone;
  }

  metaBase.memberApiContacts = memberApiContactsFromConsult(data);

  next = { ...next, acafAssociate: metaBase };

  const meaningfulChanges = changes.filter(
    (c) => !(c.field === 'acafAssociate.listed' && c.from === c.to),
  );
  const action =
    meaningfulChanges.length === 0 && prevListed === listed
      ? 'no_change'
      : meaningfulChanges.some((c) => c.field !== 'acafAssociate.listed')
        ? 'fill_empty'
        : 'status_only';

  return { nextUnit: next, changes, action };
}

export function applyNotFoundListed(
  unit: GymUnit,
  syncedAt: string,
  deactivate: boolean,
): { nextUnit: GymUnit; changes: MemberConsultSyncChange[] } | null {
  if (!deactivate) {
    const meta = unit.acafAssociate;
    const nextMeta: AcafAssociateMeta = {
      ...(meta ?? {
        cnpj: '',
        legalName: '',
        association: '',
        signedAt: syncedAt.slice(0, 10),
        contactEmail: '',
        importSource: 'admin_manual',
        importedAt: syncedAt,
      }),
      externalMemberApi: {
        ...(meta?.externalMemberApi ?? {}),
        lastSyncedAt: syncedAt,
        lastRemoteFound: false,
      },
    };
    return {
      nextUnit: { ...unit, acafAssociate: nextMeta },
      changes: [],
    };
  }
  const prevListed = unit.acafAssociate?.listed !== false;
  if (!prevListed) return null;
  return {
    nextUnit: {
      ...unit,
      acafAssociate: {
        ...unit.acafAssociate!,
        listed: false,
        externalMemberApi: {
          ...(unit.acafAssociate?.externalMemberApi ?? {}),
          lastSyncedAt: syncedAt,
          lastRemoteFound: false,
        },
      },
    },
    changes: [{ field: 'acafAssociate.listed', from: true, to: false }],
  };
}