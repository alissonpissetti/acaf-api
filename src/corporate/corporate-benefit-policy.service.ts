import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { getDomain } from '../partner/store';
import { CompanyBenefitSchedule } from './company-benefit-schedule.entity';
import { Company } from './company.entity';
import {
  currentMonthKey,
  getCorporateBenefitBounds,
  getCorporateBenefitPerMonth,
} from './corporate-domain';

export type CompanyBenefitBoundsDto = {
  min: number;
  max: number;
  defaultAmount: number;
};

export type BenefitPolicySummaryDto = {
  bounds: CompanyBenefitBoundsDto;
  currentAmount: number;
  currentEffectiveMonth: string;
  schedules: Array<{
    id: string;
    effectiveMonth: string;
    amountPerEmployee: number;
    createdAt: string;
  }>;
  nextScheduled: {
    effectiveMonth: string;
    amountPerEmployee: number;
  } | null;
};

@Injectable()
export class CorporateBenefitPolicyService {
  constructor(
    @InjectRepository(Company)
    private readonly companies: Repository<Company>,
    @InjectRepository(CompanyBenefitSchedule)
    private readonly schedules: Repository<CompanyBenefitSchedule>,
  ) {}

  getBoundsForCompany(company: Company): CompanyBenefitBoundsDto {
    const domain = getDomain() as {
      corporateBenefitPerMonth?: number;
      corporateBenefitMin?: number;
      corporateBenefitMax?: number;
    };
    const domainBounds = getCorporateBenefitBounds(domain);
    const min =
      company.benefitSubsidyMin != null
        ? Number(company.benefitSubsidyMin)
        : domainBounds.min;
    const max =
      company.benefitSubsidyMax != null
        ? Number(company.benefitSubsidyMax)
        : domainBounds.max;
    const defaultAmount = getCorporateBenefitPerMonth(domain);
    const roundedMin = Math.round(min * 100) / 100;
    const roundedMax = Math.round(max * 100) / 100;
    if (roundedMin > roundedMax) {
      throw new BadRequestException('Faixa de subsídio inválida na empresa (mínimo maior que o máximo).');
    }
    return { min: roundedMin, max: roundedMax, defaultAmount };
  }

  clampAmount(company: Company, amount: number): number {
    const { min, max } = this.getBoundsForCompany(company);
    const v = Math.round(amount * 100) / 100;
    if (v < min) {
      throw new BadRequestException(`O repasse mínimo para esta empresa é R$ ${min.toFixed(2)}.`);
    }
    if (v > max) {
      throw new BadRequestException(`O repasse máximo para esta empresa é R$ ${max.toFixed(2)}.`);
    }
    return v;
  }

  async resolveAmountForMonth(companyId: string, monthKey: string): Promise<number> {
    const company = await this.companies.findOne({ where: { id: companyId } });
    if (!company) {
      return getCorporateBenefitPerMonth(getDomain() as { corporateBenefitPerMonth?: number });
    }
    return this.resolveAmountForCompany(company, monthKey);
  }

  async resolveAmountForCompany(company: Company, monthKey: string): Promise<number> {
    const rows = await this.schedules.find({
      where: { companyId: company.id, effectiveMonth: LessThanOrEqual(monthKey) },
      order: { effectiveMonth: 'DESC' },
      take: 1,
    });
    if (rows[0]) return Number(rows[0].amountPerEmployee);
    return getCorporateBenefitPerMonth(getDomain() as { corporateBenefitPerMonth?: number });
  }

  async listSchedulesForCompany(companyId: string): Promise<CompanyBenefitSchedule[]> {
    return this.schedules.find({
      where: { companyId },
      order: { effectiveMonth: 'DESC' },
    });
  }

  async getPolicySummary(companyId: string): Promise<BenefitPolicySummaryDto> {
    const company = await this.companies.findOne({ where: { id: companyId } });
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    const bounds = this.getBoundsForCompany(company);
    const monthKey = currentMonthKey();
    const currentAmount = await this.resolveAmountForCompany(company, monthKey);
    const rows = await this.listSchedulesForCompany(companyId);

    const currentSchedule =
      rows.find((r) => r.effectiveMonth <= monthKey) ??
      null;

    const future = rows.filter((r) => r.effectiveMonth > monthKey).sort((a, b) =>
      a.effectiveMonth.localeCompare(b.effectiveMonth),
    );
    const nextScheduled = future[0]
      ? {
          effectiveMonth: future[0].effectiveMonth,
          amountPerEmployee: Number(future[0].amountPerEmployee),
        }
      : null;

    return {
      bounds,
      currentAmount,
      currentEffectiveMonth: currentSchedule?.effectiveMonth ?? monthKey,
      schedules: rows.map((r) => ({
        id: r.id,
        effectiveMonth: r.effectiveMonth,
        amountPerEmployee: Number(r.amountPerEmployee),
        createdAt: r.createdAt.toISOString(),
      })),
      nextScheduled,
    };
  }

  assertValidMonthKey(monthKey: string): void {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      throw new BadRequestException('Competência inválida. Use o formato AAAA-MM.');
    }
  }

  async createSchedule(
    companyId: string,
    effectiveMonth: string,
    amountPerEmployee: number,
    createdByUserId: string | null,
  ): Promise<CompanyBenefitSchedule> {
    const company = await this.companies.findOne({ where: { id: companyId } });
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    const mk = effectiveMonth.trim();
    this.assertValidMonthKey(mk);
    const current = currentMonthKey();
    if (mk < current) {
      throw new BadRequestException('A vigência não pode ser anterior ao mês corrente.');
    }

    const amount = this.clampAmount(company, amountPerEmployee);

    const existing = await this.schedules.findOne({
      where: { companyId, effectiveMonth: mk },
    });
    if (existing) {
      existing.amountPerEmployee = amount;
      existing.createdByUserId = createdByUserId;
      return this.schedules.save(existing);
    }

    return this.schedules.save(
      this.schedules.create({
        companyId,
        effectiveMonth: mk,
        amountPerEmployee: amount,
        createdByUserId,
      }),
    );
  }

  async updateCompanyBounds(
    companyId: string,
    input: { benefitSubsidyMin?: number | null; benefitSubsidyMax?: number | null },
  ): Promise<Company> {
    const company = await this.companies.findOne({ where: { id: companyId } });
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    if (input.benefitSubsidyMin !== undefined) {
      company.benefitSubsidyMin =
        input.benefitSubsidyMin == null ? null : Math.round(Number(input.benefitSubsidyMin) * 100) / 100;
    }
    if (input.benefitSubsidyMax !== undefined) {
      company.benefitSubsidyMax =
        input.benefitSubsidyMax == null ? null : Math.round(Number(input.benefitSubsidyMax) * 100) / 100;
    }

    this.getBoundsForCompany(company);
    return this.companies.save(company);
  }

  async findCompanyByTradeName(tradeName: string): Promise<Company | null> {
    const needle = tradeName.trim().toLowerCase();
    if (!needle) return null;
    const rows = await this.companies.find({ where: { status: 'active' } });
    return (
      rows.find(
        (c) =>
          c.tradeName.trim().toLowerCase() === needle ||
          c.legalName.trim().toLowerCase() === needle,
      ) ?? null
    );
  }
}