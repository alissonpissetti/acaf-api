import {
  getConnectFeePercentFromMemory,
  getDailyFeePercentFromMemory,
  getHealthFeePercentFromMemory,
} from '../system-settings/system-settings.service';
import { networkMovlyVertical, verticalForUnit } from './movly-vertical';
import type { AdminNetwork, ApiStore, GymUnit } from './types';

export function clampPlatformFeePercent(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 20;
  return Math.min(100, Math.max(0, n));
}

export function domainConnectFeePercent(): number {
  return clampPlatformFeePercent(getConnectFeePercentFromMemory());
}

export function domainDailyFeePercent(): number {
  return clampPlatformFeePercent(getDailyFeePercentFromMemory());
}

export function domainHealthFeePercent(): number {
  return clampPlatformFeePercent(getHealthFeePercentFromMemory());
}

function networkById(store: ApiStore, networkId: string): AdminNetwork | undefined {
  return store.networks.find((n) => n.id === networkId);
}

function unitUsesHealthFeePolicy(
  store: ApiStore,
  unit: Pick<GymUnit, 'id' | 'networkId'> | undefined,
): boolean {
  if (!unit) return false;
  const full = unit.id ? store.units.find((u) => u.id === unit.id) : undefined;
  if (full) return verticalForUnit(store, full) === 'health';
  const net = networkById(store, unit.networkId);
  return networkMovlyVertical(net) === 'health';
}

/** Saúde: unidade → rede → `healthFeePercent` global. Wellness: unidade → rede → domínio. */
function resolveHealthRepassePercent(
  store: ApiStore,
  unit: Pick<GymUnit, 'id' | 'networkId' | 'dailyFeePercentOverride'> | undefined,
): number {
  if (
    unit?.dailyFeePercentOverride != null &&
    Number.isFinite(unit.dailyFeePercentOverride)
  ) {
    return clampPlatformFeePercent(unit.dailyFeePercentOverride);
  }
  const net = unit ? networkById(store, unit.networkId) : undefined;
  if (net?.dailyFeePercentOverride != null && Number.isFinite(net.dailyFeePercentOverride)) {
    return clampPlatformFeePercent(net.dailyFeePercentOverride);
  }
  return domainHealthFeePercent();
}

export function resolveConnectFeePercentForUnit(store: ApiStore, unitId: string): number {
  const unit = store.units.find((u) => u.id === unitId);
  if (unitUsesHealthFeePolicy(store, unit)) return resolveHealthRepassePercent(store, unit);
  if (!unit) return domainConnectFeePercent();
  if (
    unit.connectFeePercentOverride != null &&
    Number.isFinite(unit.connectFeePercentOverride)
  ) {
    return clampPlatformFeePercent(unit.connectFeePercentOverride);
  }
  const net = networkById(store, unit.networkId);
  if (
    net?.connectFeePercentOverride != null &&
    Number.isFinite(net.connectFeePercentOverride)
  ) {
    return clampPlatformFeePercent(net.connectFeePercentOverride);
  }
  return domainConnectFeePercent();
}

export function resolveDailyFeePercentForUnit(store: ApiStore, unitId: string): number {
  const unit = store.units.find((u) => u.id === unitId);
  if (unitUsesHealthFeePolicy(store, unit)) return resolveHealthRepassePercent(store, unit);
  if (!unit) return domainDailyFeePercent();
  if (
    unit.dailyFeePercentOverride != null &&
    Number.isFinite(unit.dailyFeePercentOverride)
  ) {
    return clampPlatformFeePercent(unit.dailyFeePercentOverride);
  }
  const net = networkById(store, unit.networkId);
  if (net?.dailyFeePercentOverride != null && Number.isFinite(net.dailyFeePercentOverride)) {
    return clampPlatformFeePercent(net.dailyFeePercentOverride);
  }
  return domainDailyFeePercent();
}

/** Para validação no admin: aplica a mesma hierarquia sem exigir unit completo. */
export function previewConnectFeePercent(
  store: ApiStore,
  unit: Pick<GymUnit, 'id' | 'networkId' | 'connectFeePercentOverride'>,
): number {
  if (unitUsesHealthFeePolicy(store, unit)) return resolveHealthRepassePercent(store, unit);
  if (
    unit.connectFeePercentOverride != null &&
    Number.isFinite(unit.connectFeePercentOverride)
  ) {
    return clampPlatformFeePercent(unit.connectFeePercentOverride);
  }
  const net = networkById(store, unit.networkId);
  if (
    net?.connectFeePercentOverride != null &&
    Number.isFinite(net.connectFeePercentOverride)
  ) {
    return clampPlatformFeePercent(net.connectFeePercentOverride);
  }
  return domainConnectFeePercent();
}

export function previewDailyFeePercent(
  store: ApiStore,
  unit: Pick<GymUnit, 'id' | 'networkId' | 'dailyFeePercentOverride'>,
): number {
  if (unitUsesHealthFeePolicy(store, unit)) return resolveHealthRepassePercent(store, unit);
  if (
    unit.dailyFeePercentOverride != null &&
    Number.isFinite(unit.dailyFeePercentOverride)
  ) {
    return clampPlatformFeePercent(unit.dailyFeePercentOverride);
  }
  const net = networkById(store, unit.networkId);
  if (net?.dailyFeePercentOverride != null && Number.isFinite(net.dailyFeePercentOverride)) {
    return clampPlatformFeePercent(net.dailyFeePercentOverride);
  }
  return domainDailyFeePercent();
}

/** Taxa de repasse Saúde no cadastro da rede (sem unidade). */
export function previewHealthRepassePercentForNetwork(
  store: ApiStore,
  network: Pick<AdminNetwork, 'id' | 'dailyFeePercentOverride'>,
): number {
  if (
    network.dailyFeePercentOverride != null &&
    Number.isFinite(network.dailyFeePercentOverride)
  ) {
    return clampPlatformFeePercent(network.dailyFeePercentOverride);
  }
  return domainHealthFeePercent();
}
