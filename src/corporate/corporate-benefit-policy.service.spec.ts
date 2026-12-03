import { BadRequestException } from '@nestjs/common';
import { CorporateBenefitPolicyService } from './corporate-benefit-policy.service';
import type { Company } from './company.entity';

describe('CorporateBenefitPolicyService', () => {
  const company: Company = {
    id: 'c1',
    legalName: 'ACME',
    tradeName: 'ACME',
    cnpj: null,
    email: null,
    phone: null,
    status: 'active',
    enrollmentCode: 'ACME',
    commercialOwnerUserId: null,
    managerOnboardingInviteToken: null,
    managerOnboardingInviteExpiresAt: null,
    benefitSubsidyMin: 10,
    benefitSubsidyMax: 300,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  function makeService(schedules: Array<{ effectiveMonth: string; amountPerEmployee: number }>) {
    const companies = {
      findOne: jest.fn().mockResolvedValue(company),
      save: jest.fn().mockImplementation(async (c: Company) => c),
    };
    const scheduleRepo = {
      find: jest.fn().mockImplementation(async ({ where, order, take }: { where: Record<string, unknown>; order?: Record<string, string>; take?: number }) => {
        let rows = schedules.filter((s) => s.effectiveMonth <= (where.effectiveMonth as { _type?: string; _value?: string })._value);
        if (where.effectiveMonth && typeof where.effectiveMonth === 'string') {
          rows = schedules.filter((s) => s.effectiveMonth === where.effectiveMonth);
        }
        if (order?.effectiveMonth === 'DESC') {
          rows = [...schedules].sort((a, b) => b.effectiveMonth.localeCompare(a.effectiveMonth));
        }
        if (take === 1 && order?.effectiveMonth === 'DESC') {
          const eligible = schedules
            .filter((s) => s.effectiveMonth <= (Object.values(where).find((v) => typeof v === 'string') as string))
            .sort((a, b) => b.effectiveMonth.localeCompare(a.effectiveMonth));
          return eligible.slice(0, 1);
        }
        return schedules;
      }),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((x) => x),
      save: jest.fn().mockImplementation(async (x) => ({ ...x, id: 's1', createdAt: new Date() })),
    };
    return new CorporateBenefitPolicyService(companies as never, scheduleRepo as never);
  }

  it('rejects amount outside company bounds', () => {
    const svc = makeService([]);
    expect(() => svc.clampAmount(company, 5)).toThrow(BadRequestException);
    expect(() => svc.clampAmount(company, 400)).toThrow(BadRequestException);
    expect(svc.clampAmount(company, 120)).toBe(120);
  });
});