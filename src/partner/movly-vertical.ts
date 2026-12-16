import { BadRequestException } from '@nestjs/common';
import { loadStore } from './store';
import type { AdminNetwork, ApiStore, GymUnit, MovlyVertical } from './types';

export type { MovlyVertical };

export function parseMovlyVerticalParam(value?: string | null): MovlyVertical {
  return value === 'health' ? 'health' : 'fitness';
}

/** Query `vertical` em `/catalog` — `wellness` é alias de `fitness`. */
export function parseOptionalCatalogVerticalParam(
  value?: string | null,
): MovlyVertical | undefined {
  const raw = value?.trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === 'health') return 'health';
  if (raw === 'fitness' || raw === 'wellness') return 'fitness';
  return undefined;
}

export function networkMovlyVertical(network: AdminNetwork | undefined): MovlyVertical {
  return network?.movlyVertical === 'health' ? 'health' : 'fitness';
}

export function verticalForUnit(store: ApiStore, unit: GymUnit | undefined): MovlyVertical {
  if (!unit) return 'fitness';
  const network = store.networks.find((n) => n.id === unit.networkId);
  return networkMovlyVertical(network);
}

export function filterUnitIdsByVertical(
  store: ApiStore,
  unitIds: string[],
  vertical: MovlyVertical,
): string[] {
  const allowed = new Set(unitIds);
  return store.units
    .filter((u) => allowed.has(u.id))
    .filter((u) => verticalForUnit(store, u) === vertical)
    .map((u) => u.id);
}

export function assertHealthUnitPatch(store: ApiStore, unit: GymUnit): void {
  if (verticalForUnit(store, unit) !== 'health') return;
  for (const spec of unit.planSpecs ?? []) {
    if (spec.enabled) {
      throw new BadRequestException(
        'Planos de assinatura Connect não estão disponíveis na vertical movly.saúde.',
      );
    }
  }
}

export function disablePlanSpecsForHealthUnit(store: ApiStore, unit: GymUnit): GymUnit {
  if (verticalForUnit(store, unit) !== 'health') return unit;
  return {
    ...unit,
    planSpecs: (unit.planSpecs ?? []).map((spec) => ({ ...spec, enabled: false })),
  };
}

export function normalizeNetworkMovlyVertical(network: AdminNetwork): AdminNetwork {
  const movlyVertical =
    network.movlyVertical === 'health' ? 'health' : ('fitness' as MovlyVertical);
  return { ...network, movlyVertical };
}