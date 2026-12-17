import { HealthPartnerAccessService } from './health-partner-access.service';
import type { ClinicManagerAccess } from './clinic-manager-access.entity';

jest.mock('../partner/store', () => ({
  loadStore: () => ({
    networks: [{ id: 'net-1', name: 'Clínica Teste', movlyVertical: 'health' }],
    units: [
      { id: 'u1', networkId: 'net-1', unitName: 'Agenda 1' },
      { id: 'u2', networkId: 'net-1', unitName: 'Agenda 2' },
      { id: 'u-other', networkId: 'net-2', unitName: 'Outra rede' },
    ],
  }),
}));

type Row = Pick<ClinicManagerAccess, 'networkId' | 'userId' | 'role'>;

function buildService(rows: Row[], unitIdsFromTable: string[] = []) {
  const clinicManagers = {
    find: jest.fn(async ({ where }: { where: Partial<Row> }) =>
      rows.filter((r) => Object.entries(where).every(([k, v]) => r[k as keyof Row] === v)),
    ),
    findOne: jest.fn(async ({ where }: { where: Partial<Row> }) =>
      rows.find((r) => Object.entries(where).every(([k, v]) => r[k as keyof Row] === v)) ?? null,
    ),
  };
  const professionals = { findOne: jest.fn(async () => null) };
  const links = { find: jest.fn(async () => []) };
  const unitAccess = { listUnitIdsForUser: jest.fn(async () => unitIdsFromTable) };
  const service = new HealthPartnerAccessService(
    professionals as never,
    links as never,
    clinicManagers as never,
    unitAccess as never,
  );
  return service;
}

describe('HealthPartnerAccessService · secretária da clínica', () => {
  it('secretária recebe unidades da clínica, sem virar gestor', async () => {
    const service = buildService([{ networkId: 'net-1', userId: 'sec', role: 'secretary' }]);
    const access = await service.resolveAccess('sec');

    expect(access.unitIds.sort()).toEqual(['u1', 'u2']);
    expect(access.health.clinicStaffNetworkIds).toEqual(['net-1']);
    expect(access.health.clinicManagerNetworkIds).toEqual([]);
    expect(access.health.roles).toMatchObject({
      isClinicManager: false,
      isClinicStaff: true,
      isClinicStaffOnly: true,
      isProfessional: false,
    });
  });

  it('gestor mantém isClinicManager e não é staff-only', async () => {
    const service = buildService([{ networkId: 'net-1', userId: 'mgr', role: 'manager' }]);
    const access = await service.resolveAccess('mgr');

    expect(access.health.roles).toMatchObject({
      isClinicManager: true,
      isClinicStaff: false,
      isClinicStaffOnly: false,
    });
    expect(await service.isClinicManagerForNetwork('mgr', 'net-1')).toBe(true);
    expect(await service.isClinicTeamForNetwork('mgr', 'net-1')).toBe(true);
  });

  it('secretária não passa em isClinicManagerForNetwork, mas passa como equipe', async () => {
    const service = buildService([{ networkId: 'net-1', userId: 'sec', role: 'secretary' }]);

    expect(await service.isClinicManagerForNetwork('sec', 'net-1')).toBe(false);
    expect(await service.isClinicTeamForNetwork('sec', 'net-1')).toBe(true);
    expect(await service.isClinicTeamForNetwork('sec', 'net-2')).toBe(false);
    expect(await service.hasAnyPartnerHealthAccess('sec')).toBe(true);
  });

  it('secretária que também tem unidade vinculada diretamente não é staff-only', async () => {
    const service = buildService(
      [{ networkId: 'net-1', userId: 'sec', role: 'secretary' }],
      ['u-other'],
    );
    const access = await service.resolveAccess('sec');

    expect(access.health.roles.isClinicStaffOnly).toBe(false);
    expect(access.unitIds).toEqual(expect.arrayContaining(['u-other', 'u1', 'u2']));
  });
});
