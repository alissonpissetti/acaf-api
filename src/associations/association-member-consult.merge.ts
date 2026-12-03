import type { GymUnit, AcafAssociateMeta } from '../partner/types';
import { defaultWeeklySchedule } from '../partner/weeklySchedule';
import type {
  MemberConsultFoundResponse,
  MemberConsultSyncChange,
} from './association-member-consult.types';

function isBlank(value: string | null | undefined): boolean {
  return !String(value ?? '').trim();
}

function pickContactPhone(data: MemberConsultFoundResponse): string | undefined {
  const phones = data.telefones ?? [];
  const visible = phones.find((p) => p.visivel_site && p.telefone?.trim());
  const first = phones.find((p) => p.telefone?.trim());
  const raw = (visible ?? first)?.telefone?.trim();
  if (!raw) return undefined;
  return raw.replace(/\D/g, '').slice(0, 11) || undefined;
}

function weeklyScheduleIsCustomized(unit: GymUnit): boolean {
  if (!unit.weeklySchedule) return false;
  return JSON.stringify(unit.weeklySchedule) !== JSON.stringify(defaultWeeklySchedule());
}

export type UnitProtectionReason =
  | 'sync_locked'
  | 'partner_touched'
  | 'partner_user'
  | 'photos'
  | 'modalities'
  | 'daily_pass'
  | 'weekly_schedule';

export function unitProtectionReasons(
  unit: GymUnit,
  hasPartnerUser: boolean,
): UnitProtectionReason[] {
  const meta = unit.acafAssociate;
  const reasons: UnitProtectionReason[] = [];
  if (meta?.externalSyncLocked || meta?.externalMemberApi?.syncLocked) reasons.push('sync_locked');
  if (meta?.partnerTouchedAt) reasons.push('partner_touched');
  if (hasPartnerUser) reasons.push('partner_user');
  if (unit.heroPhotoDataUrl || (unit.galleryPhotoDataUrls?.length ?? 0) > 0) reasons.push('photos');
  if ((unit.modalities?.length ?? 0) > 0) reasons.push('modalities');
  if (unit.dailyPassActive && unit.dailyPassPrice > 0) reasons.push('daily_pass');
  if (weeklyScheduleIsCustomized(unit)) reasons.push('weekly_schedule');
  return reasons;
}

export function isUnitProtectedForMemberSync(unit: GymUnit, hasPartnerUser: boolean): boolean {
  return unitProtectionReasons(unit, hasPartnerUser).length > 0;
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