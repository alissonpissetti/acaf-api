jest.mock('../system-settings/system-settings.service', () => ({
  getConnectFeePercentFromMemory: () => 22,
  getDailyFeePercentFromMemory: () => 20,
  getHealthFeePercentFromMemory: () => 35,
}));

import type { ApiStore, GymUnit } from './types';
import { portalFeeFieldsFromStore } from './types';

function storeForNetwork(
  net: { id: string; name: string; movlyVertical?: 'health' },
): ApiStore {
  return {
    networkId: net.id,
    networkName: net.name,
    networks: [net],
    activeUnitId: 'u1',
    units: [{ id: 'u1', networkId: net.id } as GymUnit],
    students: [],
    payoutsByUnit: {},
    payoutHistoryByUnit: {},
    issuedCodes: [],
    checkInLog: [],
    pendingCheckIns: [],
  };
}

describe('portalFeeFieldsFromStore', () => {
  it('expõe defaultHealthFeePercent das configurações do sistema', () => {
    const fields = portalFeeFieldsFromStore(storeForNetwork({ id: 'n1', name: 'Clínica', movlyVertical: 'health' }));
    expect(fields.defaultHealthFeePercent).toBe(35);
  });

  it('usa healthFeePercent para connect/daily em rede saúde', () => {
    const fields = portalFeeFieldsFromStore(storeForNetwork({ id: 'n1', name: 'Clínica', movlyVertical: 'health' }));
    expect(fields.defaultConnectFeePercent).toBe(35);
    expect(fields.defaultDailyFeePercent).toBe(35);
  });

  it('mantém daily/connect wellness em rede fitness', () => {
    const fields = portalFeeFieldsFromStore(storeForNetwork({ id: 'n1', name: 'Academia' }));
    expect(fields.defaultConnectFeePercent).toBe(22);
    expect(fields.defaultDailyFeePercent).toBe(20);
    expect(fields.defaultHealthFeePercent).toBe(35);
  });
});