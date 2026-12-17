import { currentMonthLabelBr } from '../partner/payoutMonth';
import type { AdminNetwork, ApiStore } from '../partner/types';
import { loadStore, updateStore } from '../partner/store';
import { disablePlanSpecsForHealthUnit } from '../partner/movly-vertical';
import { buildNewUnit, emptyMonthlyPayout } from '../partner/unitFactory';
import { normalizeNetworkMovlyVertical } from '../partner/movly-vertical';
import { emptyNetworkSocialContacts } from '../partner/types';

function slugifyNetworkId(name: string): string {
  return `net_${name
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 48)}`;
}

export type ClinicAddressHint = {
  zip?: string;
  address?: string;
  number?: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state?: string;
};

export function addressHintFromClinicNetwork(networkId: string): ClinicAddressHint {
  const store = loadStore();
  const unit = store.units.find((u) => u.networkId === networkId);
  if (unit) {
    return {
      zip: unit.zip,
      address: unit.address,
      number: unit.number,
      complement: unit.complement,
      neighborhood: unit.neighborhood || 'Centro',
      city: unit.city || 'São Paulo',
      state: unit.state,
    };
  }
  return {
    zip: '01310100',
    address: 'Endereço a definir',
    neighborhood: 'Centro',
    city: 'São Paulo',
    state: 'SP',
  };
}

export function createHealthNetworkInStore(name: string): AdminNetwork {
  const trimmed = name.trim() || 'Clínica';
  let created: AdminNetwork | null = null;
  updateStore((s) => {
    let id = slugifyNetworkId(trimmed);
    if (s.networks.some((n) => n.id === id)) {
      id = `${id}_${Date.now().toString(36).slice(-4)}`;
    }
    created = normalizeNetworkMovlyVertical({
      id,
      name: trimmed,
      logoUrl: null,
      social: emptyNetworkSocialContacts(),
      commercialOwnerUserId: null,
      createdFromAdmin: true,
      movlyVertical: 'health',
    });
    s.networks.push(created);
  });
  return created!;
}

export async function createProfessionalUnitInStore(input: {
  networkId: string;
  displayName: string;
  specialties: string[];
  address: ClinicAddressHint;
  dailyPassPrice?: number;
  applyCoordinates: (unit: import('../partner/types').GymUnit) => Promise<import('../partner/types').GymUnit>;
}): Promise<string> {
  const current = loadStore();
  const modalities = input.specialties.length ? [...input.specialties] : ['Atendimento'];

  let unit = buildNewUnit(current, {
    networkId: input.networkId,
    unitName: input.displayName.trim(),
    neighborhood: input.address.neighborhood,
    city: input.address.city,
    zip: input.address.zip,
    address: input.address.address,
    number: input.address.number,
    complement: input.address.complement,
    state: input.address.state,
    description: `${input.displayName.trim()} · movly.saúde`,
    weeklySchedule: undefined,
  });

  unit = disablePlanSpecsForHealthUnit(current, unit);
  unit = {
    ...unit,
    modalities,
    dailyPassModalities: [...modalities],
    dailyPassActive: true,
    dailyPassPrice: input.dailyPassPrice ?? 89.9,
    planSpecs: unit.planSpecs.map((s) => ({ ...s, enabled: false })),
  };

  unit = await input.applyCoordinates(unit);

  updateStore((s) => {
    s.units.push(unit);
    const monthLabel = Object.values(s.payoutsByUnit)[0]?.monthLabel ?? currentMonthLabelBr();
    s.payoutsByUnit[unit.id] = emptyMonthlyPayout(monthLabel);
    s.payoutHistoryByUnit[unit.id] = [s.payoutsByUnit[unit.id]];
  });

  return unit.id;
}

export function patchUnitInStore(unitId: string, patch: Partial<import('../partner/types').GymUnit>) {
  updateStore((s) => {
    const idx = s.units.findIndex((u) => u.id === unitId);
    if (idx < 0) return;
    s.units[idx] = { ...s.units[idx]!, ...patch, id: unitId };
  });
}

/**
 * Alinha o nome das unidades "de profissional" (solo ou vínculo com clínica) ao nome profissional.
 * Retorna true se algo foi alterado. Só grava no store quando há divergência.
 */
export function syncProfessionalUnitNames(unitIds: string[], displayName: string): boolean {
  const name = displayName.trim();
  const ids = new Set(unitIds.filter(Boolean));
  if (!name || ids.size === 0) return false;
  const stale = loadStore().units.some((u) => ids.has(u.id) && u.unitName !== name);
  if (!stale) return false;
  updateStore((s) => {
    s.units = s.units.map((u) => {
      if (!ids.has(u.id) || u.unitName === name) return u;
      // Só reescreve a descrição se ainda for a padrão gerada na criação (não sobrescreve texto editado).
      const wasDefaultDescription = u.description === `${u.unitName} · movly.saúde`;
      return {
        ...u,
        unitName: name,
        ...(wasDefaultDescription ? { description: `${name} · movly.saúde` } : {}),
      };
    });
  });
  return true;
}

export function readStore(): ApiStore {
  return loadStore();
}