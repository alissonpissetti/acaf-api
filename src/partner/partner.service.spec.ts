import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CorporateAccessService } from '../corporate/corporate-access.service';
import { CorporateEmployeesService } from '../corporate/corporate-employees.service';
import { ModalitiesService } from '../modalities/modalities.service';
import { AdminService } from './admin.service';
import { PartnerService } from './partner.service';
import { PartnerStorePersistenceService } from './partner-store-persistence.service';
import { createEmptyStore } from './store-normalize';
import { registerStoreBackend } from './store';
import { UnitCoordinatesService } from './unit-coordinates.service';
import { UnitScheduleService } from './unit-schedule.service';
import { ConnectCheckoutService } from '../asaas/connect-checkout.service';
import { ConnectPlanChangeService } from '../asaas/connect-plan-change.service';
import { AccountReceivable } from '../finance/account-receivable.entity';
import { HealthConsultationSaleBackfillService } from './health-consultation-sale-backfill.service';

describe('PartnerService', () => {
  let service: PartnerService;

  beforeEach(async () => {
    const empty = createEmptyStore();
    registerStoreBackend({
      isReady: () => true,
      getStore: () => empty,
      setStore: () => {},
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PartnerService,
        {
          provide: ModalitiesService,
          useValue: {
            listActiveNames: async () => ['Musculação'],
          },
        },
        {
          provide: UnitScheduleService,
          useValue: {},
        },
        {
          provide: UnitCoordinatesService,
          useValue: {},
        },
        {
          provide: CorporateAccessService,
          useValue: {
            findActiveByEnrollmentCode: async () => null,
          },
        },
        {
          provide: CorporateEmployeesService,
          useValue: {
            verifyAppEnrollmentActivation: async () => ({ collaboratorName: 'Teste' }),
          },
        },
        {
          provide: AdminService,
          useValue: {
            getNetworkForPartner: () => ({}),
            updateNetworkForPartner: () => ({}),
            uploadNetworkLogoForPartner: async () => ({}),
          },
        },
        {
          provide: ConnectCheckoutService,
          useValue: { checkout: jest.fn() },
        },
        {
          provide: ConnectPlanChangeService,
          useValue: { changePlan: jest.fn() },
        },
        {
          provide: ConfigService,
          useValue: { get: () => undefined },
        },
        {
          provide: PartnerStorePersistenceService,
          useValue: { whenReady: async () => undefined },
        },
        {
          provide: getRepositoryToken(AccountReceivable),
          useValue: {},
        },
        {
          provide: HealthConsultationSaleBackfillService,
          useValue: { run: async () => ({ enriched: 0, created: 0, skippedFitness: 0 }) },
        },
      ],
    }).compile();

    service = module.get<PartnerService>(PartnerService);
  });

  it('returns health payload', () => {
    expect(service.getHealth()).toEqual({ status: 'ok', service: 'connect-api' });
  });

  it('returns bootstrap from persisted store', async () => {
    const boot = await service.getBootstrap();
    expect(boot).toMatchObject({ units: [] });
    expect(typeof boot.networkId).toBe('string');
    expect(typeof boot.networkName).toBe('string');
    expect(typeof boot.defaultHealthFeePercent).toBe('number');
    expect(typeof boot.defaultDailyFeePercent).toBe('number');
  });
});
