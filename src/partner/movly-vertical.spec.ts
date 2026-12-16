import {
  assertHealthUnitPatch,
  filterUnitIdsByVertical,
  networkMovlyVertical,
  parseMovlyVerticalParam,
  parseOptionalCatalogVerticalParam,
} from './movly-vertical';
import type { ApiStore, GymUnit } from './types';

function minimalStore(overrides: Partial<ApiStore>): ApiStore {
  return {
    networkId: 'net_a',
    networkName: 'A',
    networks: [
      { id: 'net_fit', name: 'Gym' },
      { id: 'net_health', name: 'Clinic', movlyVertical: 'health' },
    ],
    activeUnitId: 'u1',
    units: [
      { id: 'u_fit', networkId: 'net_fit' } as GymUnit,
      { id: 'u_health', networkId: 'net_health' } as GymUnit,
    ],
    students: [],
    payoutsByUnit: {},
    payoutHistoryByUnit: {},
    issuedCodes: [],
    checkInLog: [],
    pendingCheckIns: [],
    ...overrides,
  };
}

describe('movly-vertical', () => {
  it('parseMovlyVerticalParam', () => {
    expect(parseMovlyVerticalParam(undefined)).toBe('fitness');
    expect(parseMovlyVerticalParam('health')).toBe('health');
  });

  it('parseOptionalCatalogVerticalParam', () => {
    expect(parseOptionalCatalogVerticalParam(undefined)).toBeUndefined();
    expect(parseOptionalCatalogVerticalParam('')).toBeUndefined();
    expect(parseOptionalCatalogVerticalParam('wellness')).toBe('fitness');
    expect(parseOptionalCatalogVerticalParam('fitness')).toBe('fitness');
    expect(parseOptionalCatalogVerticalParam('health')).toBe('health');
  });

  it('filtra unidades por vertical health', () => {
    const store = minimalStore({});
    const ids = filterUnitIdsByVertical(store, ['u_fit', 'u_health'], 'health');
    expect(ids).toEqual(['u_health']);
  });

  it('networkMovlyVertical default fitness', () => {
    expect(networkMovlyVertical({ id: 'x', name: 'N' })).toBe('fitness');
    expect(networkMovlyVertical({ id: 'x', name: 'N', movlyVertical: 'health' })).toBe('health');
  });

  it('assertHealthUnitPatch bloqueia planos habilitados', () => {
    const store = minimalStore({});
    const unit = {
      ...store.units.find((u) => u.id === 'u_health')!,
      planSpecs: [{ planId: 'connect_basic', enabled: true, priceCents: 0 }],
    };
    expect(() => assertHealthUnitPatch(store, unit)).toThrow(/movly\.saúde/);
  });
});