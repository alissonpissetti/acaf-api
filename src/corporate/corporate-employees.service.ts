import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { normalizeHolderKey } from '../partner/checkIn';
import { findConnectMemberForPlatformUser } from '../partner/connectMember';
import { purgeConnectDataForUserIdentity } from '../partner/purgeHolderFromStore';
import { getDomain, loadStore } from '../partner/store';
import type { ConnectPlanId } from '../partner/types';
import {
  getPartnerClientDetail,
  type PartnerClientCheckIn,
  type PartnerClientDetail,
} from '../partner/partnerClients';
import { SmsService } from '../sms/sms.service';
import { User, UserRole } from '../users/user.entity';
import {
  formatCpf,
  formatMobilePhone,
  isValidCpf,
  isValidMobilePhone,
  normalizeCpf,
  normalizeMobilePhone,
} from '../users/person.utils';
import { CorporateAccessService } from './corporate-access.service';
import { CompanyEmployee, type CompanyEmployeeStatus } from './company-employee.entity';
import { CompanyInvite } from './company-invite.entity';
import { CompanyInvoice } from './company-invoice.entity';
import { Company } from './company.entity';
import { CorporateBenefitPolicyService } from './corporate-benefit-policy.service';
import { currentMonthKey } from './corporate-domain';
import {
  buildCorporateOnboardingShare,
  type CorporateOnboardingShare,
} from './corporate-onboarding-share';

export type EmployeeMonthlyUsageRow = {
  employeeId: string;
  name: string;
  email: string;
  status: CompanyEmployeeStatus;
  /** Dias distintos com check-in de assinante (plano) no mês civil. */
  memberCheckInDaysInMonth: number;
  /** Dias distintos com uso de diária no mês civil. */
  dailyPassVisitDaysInMonth: number;
  subscriptionPlanId?: ConnectPlanId;
  subscriptionPlanName?: string;
  relationship: string;
  /** Entra no cálculo da fatura: ativo no RH com uso no app no mês (check-in ou diária). */
  includedInMonthlyInvoice: boolean;
  /** Valor do benefício por colaborador cobrado neste mês (0 se não entra na fatura). */
  invoiceLineAmount: number;
  /** Motivo de exclusão da fatura — `null` quando incluso. */
  invoiceExclusionReason: string | null;
};

export type EmployeesUsageInvoiceBilling = {
  unitAmount: number;
  billedEmployeeCount: number;
  invoiceTotalAmount: number;
  invoiceStatus: 'open' | 'paid' | null;
  invoiceGeneratedAt: string | null;
};

export type PlanUsageInMonth = {
  subscriptionPlanId: string | null;
  subscriptionPlanName: string;
  /** Colaboradores com esse plano atual no app (entre os da empresa). */
  employeeCount: number;
  /** Soma dos dias-distintos de check-in de assinante no mês por colaborador neste plano. */
  sumMemberCheckInDays: number;
  /** Soma dos dias-distintos de diária no mês por colaborador neste plano. */
  sumDailyPassVisitDays: number;
};

export type EmployeeMonthCheckInDto = {
  id: string;
  validatedAt: string;
  unitName: string;
  type: string;
};

export type EmployeeMonthCheckInsResponse = {
  employeeId: string;
  name: string;
  monthKey: string;
  checkIns: EmployeeMonthCheckInDto[];
};

export type EmployeesUsageReport = {
  monthKey: string;
  company: { id: string; tradeName: string; legalName: string };
  totals: {
    employees: number;
    memberCheckInDaysInMonth: number;
    dailyPassVisitDaysInMonth: number;
  };
  invoiceBilling: EmployeesUsageInvoiceBilling;
  rows: EmployeeMonthlyUsageRow[];
  byPlan: PlanUsageInMonth[];
};

export type EmployeeDto = {
  id: string;
  userId: string;
  name: string;
  email: string;
  cpf: string | null;
  mobilePhone: string | null;
  status: CompanyEmployeeStatus;
  invitedAt: string | null;
  activatedAt: string | null;
  enrollmentCode?: string;
  /** Situação de cobrança no mês civil atual (fatura corporativa). */
  billing?: {
    monthKey: string;
    /** Ativo com uso no app no mês civil atual. */
    includedInMonthlyInvoice: boolean;
    /** `null` se ainda não há fatura gerada para o mês. */
    invoiceStatus: 'open' | 'paid' | null;
  };
};

@Injectable()
export class CorporateEmployeesService {
  constructor(
    @InjectRepository(CompanyEmployee)
    private readonly employees: Repository<CompanyEmployee>,
    @InjectRepository(CompanyInvite)
    private readonly invites: Repository<CompanyInvite>,
    @InjectRepository(CompanyInvoice)
    private readonly companyInvoices: Repository<CompanyInvoice>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly access: CorporateAccessService,
    @InjectRepository(Company)
    private readonly companies: Repository<Company>,
    private readonly mail: MailService,
    private readonly sms: SmsService,
    private readonly config: ConfigService,
    private readonly benefitPolicy: CorporateBenefitPolicyService,
  ) {}

  private async resolveUnitAmount(
    companyId: string,
    monthKey: string,
    invoiceRow: CompanyInvoice | null,
  ): Promise<number> {
    if (invoiceRow) return Number(invoiceRow.unitAmount);
    return this.benefitPolicy.resolveAmountForMonth(companyId, monthKey);
  }

  private onboardingShareFor(company: Company, enrollmentCode: string): CorporateOnboardingShare {
    return buildCorporateOnboardingShare(
      this.config,
      enrollmentCode,
      company.tradeName || company.legalName,
    );
  }

  private toDto(row: CompanyEmployee, enrollmentCode?: string, billing?: EmployeeDto['billing']): EmployeeDto {
    const user = row.user;
    return {
      id: row.id,
      userId: row.userId,
      name: user?.name ?? '',
      email: user?.email ?? '',
      cpf: user?.cpf ? formatCpf(user.cpf) : null,
      mobilePhone: user?.mobilePhone ? formatMobilePhone(user.mobilePhone) : null,
      status: row.status,
      invitedAt: row.invitedAt?.toISOString() ?? null,
      activatedAt: row.activatedAt?.toISOString() ?? null,
      enrollmentCode,
      billing,
    };
  }

  private companyNameMatches(company: Company, detailCompanyName?: string | null): boolean {
    const cand = (detailCompanyName ?? '').trim().toLowerCase();
    if (!cand) return false;
    const a = company.tradeName?.trim().toLowerCase() ?? '';
    const b = company.legalName?.trim().toLowerCase() ?? '';
    return cand === a || cand === b || a.includes(cand) || cand.includes(a);
  }

  private connectPlanLabel(planId?: ConnectPlanId): string | undefined {
    if (!planId) return undefined;
    const domain = getDomain() as { connectPlans?: Array<{ id: string; name?: string }> };
    const plan = domain.connectPlans?.find((p) => p.id === planId);
    return plan?.name ?? planId;
  }

  private invoiceLineForEmployee(
    status: CompanyEmployeeStatus,
    unitAmount: number,
    usage: { memberCheckInDaysInMonth: number; dailyPassVisitDaysInMonth: number },
  ): Pick<EmployeeMonthlyUsageRow, 'includedInMonthlyInvoice' | 'invoiceLineAmount' | 'invoiceExclusionReason'> {
    if (status !== 'active') {
      return {
        includedInMonthlyInvoice: false,
        invoiceLineAmount: 0,
        invoiceExclusionReason: this.invoiceExclusionReason(status),
      };
    }
    const hasUsage =
      usage.memberCheckInDaysInMonth > 0 || usage.dailyPassVisitDaysInMonth > 0;
    if (!hasUsage) {
      return {
        includedInMonthlyInvoice: false,
        invoiceLineAmount: 0,
        invoiceExclusionReason: 'Sem uso no app neste mês — não entra na fatura',
      };
    }
    return {
      includedInMonthlyInvoice: true,
      invoiceLineAmount: unitAmount,
      invoiceExclusionReason: null,
    };
  }

  private invoiceExclusionReason(status: CompanyEmployeeStatus): string {
    switch (status) {
      case 'inactive':
        return 'Inativo no RH — não entra na fatura';
      case 'pending':
        return 'Cadastro pendente — não entra na fatura';
      case 'invited':
        return 'Convite enviado — aguardando ativação';
      default:
        return 'Status não elegível para cobrança';
    }
  }

  private assertValidMonthKey(monthKey: string): void {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      throw new BadRequestException('Parâmetro monthKey inválido. Use o formato AAAA-MM.');
    }
  }

  private distinctVisitDaysInMonth(
    checkIns: PartnerClientCheckIn[],
    monthPrefix: string,
    type: 'connect_member' | 'daily_pass',
  ): number {
    const days = new Set<string>();
    for (const c of checkIns) {
      if (c.type !== type) continue;
      if (!c.validatedAt.startsWith(monthPrefix)) continue;
      days.add(c.validatedAt.slice(0, 10));
    }
    return days.size;
  }

  private relationshipFromFilteredCheckIns(detail: PartnerClientDetail): string {
    let hadConnect = false;
    let hadDaily = false;
    for (const c of detail.checkIns ?? []) {
      if (c.type === 'connect_member') hadConnect = true;
      if (c.type === 'daily_pass') hadDaily = true;
    }
    const isPrimary = detail.isPrimaryMember;
    if (isPrimary && hadDaily) return 'mixed';
    if (isPrimary) return 'primary';
    if (hadConnect && hadDaily) return 'mixed';
    if (hadDaily) return 'daily_pass';
    if (hadConnect) return 'visitor';
    return 'visitor';
  }

  private filterUsageForCompany(company: Company, detail: PartnerClientDetail): PartnerClientDetail {
    const students = (detail.studentRecords ?? []).filter((s) =>
      this.companyNameMatches(company, s.companyName),
    );
    const checkIns = (detail.checkIns ?? []).filter((c) => {
      if (c.type === 'connect_member') return true;
      if (c.type === 'daily_pass') {
        return students.some((st) => st.unitId === c.unitId);
      }
      return false;
    });
    let primaryHistory = detail.primaryHistory;
    if (!this.companyNameMatches(company, detail.companyName) && students.length === 0) {
      primaryHistory = { ...detail.primaryHistory, changes: [] };
    }
    return {
      ...detail,
      studentRecords: students,
      checkIns,
      primaryHistory,
    };
  }

  private async enrollmentCodeFor(company: Company): Promise<string> {
    return this.access.ensureEnrollmentCode(company);
  }

  async listEmployees(companyId: string): Promise<EmployeeDto[]> {
    const rows = await this.employees.find({
      where: { companyId },
      relations: ['user'],
      order: { createdAt: 'DESC' },
    });
    const company = await this.companies.findOne({ where: { id: companyId } });
    if (company) {
      for (const row of rows) {
        if (row.status === 'invited' || row.status === 'pending') {
          await this.tryReconcileEmployeeActivation(company, row);
        }
      }
    }
    let billingBase: { monthKey: string; invoiceStatus: 'open' | 'paid' | null } | null = null;
    let includedByEmployeeId = new Map<string, boolean>();
    if (company) {
      const mk = currentMonthKey();
      const inv = await this.companyInvoices.findOne({
        where: { companyId: company.id, monthKey: mk },
      });
      billingBase = {
        monthKey: mk,
        invoiceStatus: inv?.status ?? null,
      };
      const report = await this.getEmployeesUsageReport(company.id, mk);
      includedByEmployeeId = new Map(
        report.rows.map((r) => [r.employeeId, r.includedInMonthlyInvoice]),
      );
    }
    return rows.map((r) => {
      const billing =
        billingBase != null
          ? {
              monthKey: billingBase.monthKey,
              includedInMonthlyInvoice: includedByEmployeeId.get(r.id) ?? false,
              invoiceStatus: billingBase.invoiceStatus,
            }
          : undefined;
      return this.toDto(r, undefined, billing);
    });
  }

  async getEmployeeUsage(companyId: string, employeeId: string) {
    const row = await this.employees.findOne({
      where: { id: employeeId, companyId },
      relations: ['user'],
    });
    if (!row?.user) throw new NotFoundException('Colaborador não encontrado.');

    const company = await this.companies.findOne({ where: { id: companyId } });
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    const mk = currentMonthKey();
    const inv = await this.companyInvoices.findOne({
      where: { companyId: company.id, monthKey: mk },
    });

    const store = loadStore();
    const unitIds = store.units.map((u) => u.id);
    const linkedMember = this.resolveConnectMemberForEmployeeUser(row.user);
    const holderKey = linkedMember?.holderKey ?? normalizeHolderKey(row.user.name);
    let detail = getPartnerClientDetail(store, unitIds, holderKey, 'all');
    if (!detail) {
      const empty: PartnerClientDetail = {
        holderKey,
        name: row.user.name.trim(),
        isPrimaryMember: false,
        totalCheckIns: 0,
        checkInsThisMonth: 0,
        dailyPassesTotal: 0,
        dailyPassesThisMonth: 0,
        relationship: 'visitor',
        checkIns: [],
        primaryHistory: { changes: [] },
        studentRecords: [],
      };
      detail = empty;
    }

    const filtered = this.filterUsageForCompany(company, detail);
    if (!filtered.email?.trim() && row.user.email) {
      filtered.email = row.user.email.trim();
    }
    if (!filtered.cpf && row.user.cpf) {
      filtered.cpf = formatCpf(row.user.cpf);
    }
    const unitAmount = await this.resolveUnitAmount(companyId, mk, inv);
    const connectDays = this.distinctVisitDaysInMonth(filtered.checkIns, mk, 'connect_member');
    const dailyDays = this.distinctVisitDaysInMonth(filtered.checkIns, mk, 'daily_pass');
    const line = this.invoiceLineForEmployee(row.status, unitAmount, {
      memberCheckInDaysInMonth: connectDays,
      dailyPassVisitDaysInMonth: dailyDays,
    });
    const employee = this.toDto(row, undefined, {
      monthKey: mk,
      includedInMonthlyInvoice: line.includedInMonthlyInvoice,
      invoiceStatus: inv?.status ?? null,
    });

    return {
      employee,
      company: {
        id: company.id,
        tradeName: company.tradeName,
        legalName: company.legalName,
      },
      usage: filtered,
    };
  }

  async getEmployeeCheckInsForMonth(
    companyId: string,
    employeeId: string,
    monthKey: string,
  ): Promise<EmployeeMonthCheckInsResponse> {
    const mk = monthKey.trim();
    this.assertValidMonthKey(mk);

    const row = await this.employees.findOne({
      where: { id: employeeId, companyId },
      relations: ['user'],
    });
    if (!row?.user) throw new NotFoundException('Colaborador não encontrado.');

    const company = await this.companies.findOne({ where: { id: companyId } });
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    const store = loadStore();
    const unitIds = store.units.map((u) => u.id);
    const linkedMember = this.resolveConnectMemberForEmployeeUser(row.user);
    const holderKey = linkedMember?.holderKey ?? normalizeHolderKey(row.user.name);
    const detail = getPartnerClientDetail(store, unitIds, holderKey, 'all');

    if (!detail) {
      return {
        employeeId: row.id,
        name: row.user.name.trim(),
        monthKey: mk,
        checkIns: [],
      };
    }

    const filtered = this.filterUsageForCompany(company, detail);
    const checkIns = (filtered.checkIns ?? [])
    .filter((c) => c.validatedAt.startsWith(mk))
    .sort((a, b) => b.validatedAt.localeCompare(a.validatedAt))
    .map((c) => ({
      id: c.id,
      validatedAt: c.validatedAt,
      unitName: c.unitName,
      type: c.type,
    }));

    return {
      employeeId: row.id,
      name: row.user.name.trim(),
      monthKey: mk,
      checkIns,
    };
  }

  async getEmployeesUsageReport(companyId: string, monthKey: string): Promise<EmployeesUsageReport> {
    const mk = monthKey.trim();
    this.assertValidMonthKey(mk);

    const company = await this.companies.findOne({ where: { id: companyId } });
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    const invoiceRow = await this.companyInvoices.findOne({
      where: { companyId: company.id, monthKey: mk },
    });
    const unitAmount = await this.resolveUnitAmount(company.id, mk, invoiceRow);
    const billedEmployeeCount = invoiceRow?.activeEmployees ?? 0;
    const invoiceTotalAmount = invoiceRow ? Number(invoiceRow.totalAmount) : 0;

    const rows = await this.employees.find({
      where: { companyId },
      relations: ['user'],
      order: { createdAt: 'DESC' },
    });

    const store = loadStore();
    const unitIds = store.units.map((u) => u.id);
    const monthPrefix = mk;

    const employeeRows: EmployeeMonthlyUsageRow[] = [];
    const planMap = new Map<
      string,
      {
        subscriptionPlanId: string | null;
        subscriptionPlanName: string;
        employeeCount: number;
        sumC: number;
        sumD: number;
      }
    >();

    const ensurePlan = (planId: string | null, planName: string) => {
      const key = planId ?? '__none__';
      let entry = planMap.get(key);
      if (!entry) {
        entry = {
          subscriptionPlanId: planId,
          subscriptionPlanName: planName,
          employeeCount: 0,
          sumC: 0,
          sumD: 0,
        };
        planMap.set(key, entry);
      }
      return entry;
    };

    for (const row of rows) {
      if (!row.user) continue;

      const linkedMember = this.resolveConnectMemberForEmployeeUser(row.user);
      const holderKey = linkedMember?.holderKey ?? normalizeHolderKey(row.user.name);
      let detail = getPartnerClientDetail(store, unitIds, holderKey, 'all');
      if (!detail) {
        employeeRows.push({
          employeeId: row.id,
          name: row.user.name.trim(),
          email: row.user.email ?? '',
          status: row.status,
          memberCheckInDaysInMonth: 0,
          dailyPassVisitDaysInMonth: 0,
          relationship: 'visitor',
          ...this.invoiceLineForEmployee(row.status, unitAmount, {
            memberCheckInDaysInMonth: 0,
            dailyPassVisitDaysInMonth: 0,
          }),
        });
        const none = ensurePlan(null, 'Sem plano');
        none.employeeCount += 1;
        continue;
      }

      const filtered = this.filterUsageForCompany(company, detail);
      const connectDays = this.distinctVisitDaysInMonth(filtered.checkIns, monthPrefix, 'connect_member');
      const dailyDays = this.distinctVisitDaysInMonth(filtered.checkIns, monthPrefix, 'daily_pass');
      const planId = filtered.primaryHistory?.connectPlanId ?? filtered.connectPlanId;
      const planName =
        filtered.primaryHistory?.connectPlanName ?? this.connectPlanLabel(planId) ?? 'Sem plano';

      employeeRows.push({
        employeeId: row.id,
        name: row.user.name.trim(),
        email: row.user.email?.trim() ?? '',
        status: row.status,
        memberCheckInDaysInMonth: connectDays,
        dailyPassVisitDaysInMonth: dailyDays,
        subscriptionPlanId: planId,
        subscriptionPlanName: planName,
        relationship: this.relationshipFromFilteredCheckIns(filtered),
        ...this.invoiceLineForEmployee(row.status, unitAmount, {
          memberCheckInDaysInMonth: connectDays,
          dailyPassVisitDaysInMonth: dailyDays,
        }),
      });

      const p = ensurePlan(planId ?? null, planName);
      p.employeeCount += 1;
      p.sumC += connectDays;
      p.sumD += dailyDays;
    }

    const byPlan: PlanUsageInMonth[] = [...planMap.values()]
      .map((p) => ({
        subscriptionPlanId: p.subscriptionPlanId,
        subscriptionPlanName: p.subscriptionPlanName,
        employeeCount: p.employeeCount,
        sumMemberCheckInDays: p.sumC,
        sumDailyPassVisitDays: p.sumD,
      }))
      .sort((a, b) =>
        a.subscriptionPlanName.localeCompare(b.subscriptionPlanName, 'pt-BR', { sensitivity: 'base' }),
      );

    const totals = employeeRows.reduce(
      (acc, r) => {
        acc.memberCheckInDaysInMonth += r.memberCheckInDaysInMonth;
        acc.dailyPassVisitDaysInMonth += r.dailyPassVisitDaysInMonth;
        return acc;
      },
      { memberCheckInDaysInMonth: 0, dailyPassVisitDaysInMonth: 0 },
    );

    const includedCountFromRows = employeeRows.filter((r) => r.includedInMonthlyInvoice).length;

    return {
      monthKey: mk,
      company: {
        id: company.id,
        tradeName: company.tradeName,
        legalName: company.legalName,
      },
      totals: {
        employees: employeeRows.length,
        memberCheckInDaysInMonth: totals.memberCheckInDaysInMonth,
        dailyPassVisitDaysInMonth: totals.dailyPassVisitDaysInMonth,
      },
      invoiceBilling: {
        unitAmount,
        billedEmployeeCount: invoiceRow ? billedEmployeeCount : includedCountFromRows,
        invoiceTotalAmount: invoiceRow
          ? invoiceTotalAmount
          : Math.round(includedCountFromRows * unitAmount * 100) / 100,
        invoiceStatus: invoiceRow?.status ?? null,
        invoiceGeneratedAt: invoiceRow?.generatedAt.toISOString() ?? null,
      },
      rows: employeeRows,
      byPlan,
    };
  }

  /** Linhas para extrato no checkout público — reusa o relatório e faz fallback aos ativos na fatura. */
  async getUsageRowsForInvoiceCheckout(companyId: string, monthKey: string): Promise<EmployeeMonthlyUsageRow[]> {
    const report = await this.getEmployeesUsageReport(companyId, monthKey);
    if (report.rows.length > 0) {
      return report.rows;
    }

    const company = await this.companies.findOne({ where: { id: companyId } });
    if (!company) return [];

    const invoiceRow = await this.companyInvoices.findOne({
      where: { companyId: company.id, monthKey },
    });
    const unitAmount = await this.resolveUnitAmount(company.id, monthKey, invoiceRow);

    const actives = await this.employees.find({
      where: { companyId, status: 'active' },
      relations: ['user'],
      order: { createdAt: 'DESC' },
    });

    return actives
      .filter((row) => row.user)
      .map((row) => ({
        employeeId: row.id,
        name: row.user!.name.trim(),
        email: row.user!.email?.trim() ?? '',
        status: row.status,
        memberCheckInDaysInMonth: 0,
        dailyPassVisitDaysInMonth: 0,
        subscriptionPlanId: undefined,
        subscriptionPlanName: undefined,
        relationship: 'visitor',
        ...this.invoiceLineForEmployee(row.status, unitAmount, {
          memberCheckInDaysInMonth: 0,
          dailyPassVisitDaysInMonth: 0,
        }),
      }));
  }

  async countByStatus(companyId: string, status: CompanyEmployeeStatus): Promise<number> {
    return this.employees.count({ where: { companyId, status } });
  }

  /** Totais globais por status (base corporativa). */
  async countEmployeesOverview(): Promise<{
    total: number;
    active: number;
    invited: number;
    pending: number;
    inactive: number;
  }> {
    const rows = await this.employees
      .createQueryBuilder('e')
      .select('e.status', 'status')
      .addSelect('COUNT(*)', 'cnt')
      .groupBy('e.status')
      .getRawMany<{ status: CompanyEmployeeStatus; cnt: string }>();

    const out = { total: 0, active: 0, invited: 0, pending: 0, inactive: 0 };
    for (const row of rows) {
      const n = Number(row.cnt) || 0;
      out.total += n;
      if (row.status === 'active') out.active = n;
      else if (row.status === 'invited') out.invited = n;
      else if (row.status === 'pending') out.pending = n;
      else if (row.status === 'inactive') out.inactive = n;
    }
    return out;
  }

  /**
   * No cadastro público da empresa, o gestor já tem usuário corporativo — cria o vínculo
   * em acaf_company_employees para aparecer na lista "Colaboradores" (mesmo fluxo que add manual).
   */
  async linkManagerUserAsEmployee(companyId: string, managerUserId: string): Promise<void> {
    const existing = await this.employees.findOne({
      where: { companyId, userId: managerUserId },
    });
    if (existing) return;

    await this.employees.save(
      this.employees.create({
        companyId,
        userId: managerUserId,
        status: 'pending',
        invitedAt: null,
        activatedAt: null,
      }),
    );
  }

  async addEmployee(
    company: Company,
    input: { name: string; email: string; cpf?: string; mobilePhone: string },
  ): Promise<EmployeeDto> {
    const name = input.name.trim();
    const email = input.email.toLowerCase().trim();
    if (!name || !email) {
      throw new BadRequestException('Informe nome e e-mail do colaborador.');
    }

    const mobilePhone = normalizeMobilePhone(input.mobilePhone);
    if (!isValidMobilePhone(mobilePhone)) {
      throw new BadRequestException('Informe um celular válido do colaborador.');
    }

    const cpfDigits = input.cpf ? normalizeCpf(input.cpf) : null;
    if (cpfDigits && !isValidCpf(cpfDigits)) {
      throw new BadRequestException('CPF inválido.');
    }

    const user = await this.resolveEmployeeUser({ name, email, cpfDigits, mobilePhone });

    const existing = await this.employees.findOne({
      where: { companyId: company.id, userId: user.id },
      relations: ['user'],
    });
    if (existing) {
      return this.reconcileExistingEmployeeLink(company, existing, user);
    }

    const employee = await this.employees.save(
      this.employees.create({
        companyId: company.id,
        userId: user.id,
        status: 'pending',
        invitedAt: null,
        activatedAt: null,
      }),
    );

    employee.user = user;
    return this.toDto(employee);
  }

  /**
   * Colaborador já vinculado à empresa (ex.: reimportação / novo convite): atualiza dados do usuário
   * e reabre o vínculo se estiver inativo — sem duplicar cadastro em acaf_users.
   */
  private async reconcileExistingEmployeeLink(
    _company: Company,
    existing: CompanyEmployee,
    user: User,
  ): Promise<EmployeeDto> {
    existing.user = user;
    if (existing.status === 'inactive') {
      existing.status = 'pending';
      existing.invitedAt = null;
      existing.activatedAt = null;
    }
    const saved = await this.employees.save(existing);
    return this.toDto(saved);
  }

  /**
   * Reusa o cadastro existente (e-mail, CPF ou celular) em vez de inserir um usuário duplicado.
   * Celular e e-mail são únicos em acaf_users — o convite corporativo precisa achar a pessoa pelos três.
   */
  private async resolveEmployeeUser(input: {
    name: string;
    email: string;
    cpfDigits: string | null;
    mobilePhone: string;
  }): Promise<User> {
    const { name, email, cpfDigits, mobilePhone } = input;
    const [byEmail, byCpf, byPhone] = await Promise.all([
      this.users.findOne({ where: { email } }),
      cpfDigits ? this.users.findOne({ where: { cpf: cpfDigits } }) : Promise.resolve(null),
      this.users.findOne({ where: { mobilePhone } }),
    ]);

    const matches = [byEmail, byCpf, byPhone].filter((row): row is User => Boolean(row));
    const unique = new Map(matches.map((row) => [row.id, row]));

    if (unique.size > 1) {
      throw new ConflictException(
        'E-mail, CPF e celular informados pertencem a cadastros diferentes. Confira os dados do colaborador.',
      );
    }

    if (unique.size === 1) {
      const user = [...unique.values()][0]!;
      if (name) user.name = name;

      if (email && email !== user.email) {
        const byEmailOther = await this.users.findOne({ where: { email } });
        if (byEmailOther && byEmailOther.id !== user.id) {
          throw new ConflictException('Já existe um usuário com este e-mail.');
        }
        user.email = email;
      }

      if (mobilePhone && mobilePhone !== user.mobilePhone) {
        const byPhoneOther = await this.users.findOne({ where: { mobilePhone } });
        if (byPhoneOther && byPhoneOther.id !== user.id) {
          throw new ConflictException('Já existe um usuário com este celular.');
        }
        user.mobilePhone = mobilePhone;
      }

      if (cpfDigits !== null) {
        await this.applyUserCpfUpdate(user, cpfDigits);
      }

      try {
        return await this.users.save(user);
      } catch (error) {
        this.rethrowDuplicateUser(error);
      }
    }

    try {
      return await this.users.save(
        this.users.create({
          name,
          email,
          cpf: cpfDigits,
          mobilePhone,
          passwordHash: null,
          roles: [UserRole.MEMBER],
          active: true,
        }),
      );
    } catch (error) {
      this.rethrowDuplicateUser(error);
    }
  }

  private rethrowDuplicateUser(error: unknown): never {
    if (error instanceof QueryFailedError) {
      const code = (error as QueryFailedError & { driverError?: { code?: string } }).driverError
        ?.code;
      if (code === 'ER_DUP_ENTRY' || /Duplicate entry/i.test(error.message)) {
        throw new ConflictException('Já existe um usuário com este e-mail, CPF ou celular.');
      }
    }
    throw error;
  }

  /**
   * Cadastro em lote (portal corporativo). Reaproveita as mesmas regras de {@link addEmployee};
   * duplicatas na empresa viram linha ignorada, não interrompem o restante.
   */
  async addEmployeesBulk(
    company: Company,
    rows: Array<{ name: string; email: string; cpf?: string; mobilePhone: string }>,
  ): Promise<{
    created: number;
    skipped: number;
    failed: number;
    details: Array<{
      index: number;
      email?: string;
      outcome: 'created' | 'skipped' | 'error';
      message?: string;
    }>;
  }> {
    const max = 500;
    if (!Array.isArray(rows)) {
      throw new BadRequestException('Envie uma lista de colaboradores (employees).');
    }
    if (rows.length === 0) {
      throw new BadRequestException('A lista está vazia.');
    }
    if (rows.length > max) {
      throw new BadRequestException(`No máximo ${max} colaboradores por importação.`);
    }

    let created = 0;
    let skipped = 0;
    let failed = 0;
    const details: Array<{
      index: number;
      email?: string;
      outcome: 'created' | 'skipped' | 'error';
      message?: string;
    }> = [];

    const pushDetail = (
      index: number,
      email: string | undefined,
      outcome: 'created' | 'skipped' | 'error',
      message?: string,
    ) => {
      if (details.length >= 200) return;
      details.push({ index, email, outcome, message });
    };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      try {
        await this.addEmployee(company, row);
        created++;
        pushDetail(i + 1, row.email?.toLowerCase()?.trim(), 'created');
      } catch (e) {
        const email = typeof row.email === 'string' ? row.email.toLowerCase().trim() : undefined;
        if (e instanceof ConflictException) {
          skipped++;
          pushDetail(i + 1, email, 'skipped', e.message);
        } else if (e instanceof BadRequestException) {
          failed++;
          pushDetail(i + 1, email, 'error', e.message);
        } else {
          failed++;
          pushDetail(i + 1, email, 'error', 'Erro ao cadastrar.');
        }
      }
    }

    return { created, skipped, failed, details };
  }

  private async getEmployeeOrThrow(companyId: string, employeeId: string): Promise<CompanyEmployee> {
    const row = await this.employees.findOne({
      where: { id: employeeId, companyId },
      relations: ['user'],
    });
    if (!row) throw new NotFoundException('Colaborador não encontrado.');
    return row;
  }

  private assertCanShareCode(row: CompanyEmployee): void {
    if (row.status === 'active') {
      throw new BadRequestException('Colaborador já está ativo.');
    }
    if (row.status === 'inactive') {
      throw new BadRequestException('Reative o colaborador antes de enviar o código.');
    }
  }

  private async markCodeShared(employee: CompanyEmployee): Promise<void> {
    employee.status = 'invited';
    employee.invitedAt = new Date();
    await this.employees.save(employee);
  }

  async getEnrollmentCode(company: Company): Promise<CorporateOnboardingShare> {
    const enrollmentCode = await this.enrollmentCodeFor(company);
    return this.onboardingShareFor(company, enrollmentCode);
  }

  async getInviteLink(company: Company, employeeId: string): Promise<CorporateOnboardingShare> {
    const row = await this.getEmployeeOrThrow(company.id, employeeId);
    this.assertCanShareCode(row);
    const enrollmentCode = await this.enrollmentCodeFor(company);
    return this.onboardingShareFor(company, enrollmentCode);
  }

  async sendInviteEmail(company: Company, employeeId: string): Promise<EmployeeDto> {
    const row = await this.getEmployeeOrThrow(company.id, employeeId);
    this.assertCanShareCode(row);

    const enrollmentCode = await this.enrollmentCodeFor(company);
    const mailResult = await this.mail.sendEmployeeEnrollmentCode({
      to: row.user.email,
      employeeName: row.user.name,
      companyName: company.tradeName || company.legalName,
      enrollmentCode,
    });

    if (!mailResult.sent) {
      throw new BadRequestException(
        mailResult.reason ??
          'Não foi possível enviar o e-mail. Use "Copiar código" e envie manualmente ao colaborador.',
      );
    }

    await this.markCodeShared(row);
    return this.toDto(row, enrollmentCode);
  }

  async sendInviteSms(company: Company, employeeId: string): Promise<EmployeeDto> {
    const row = await this.getEmployeeOrThrow(company.id, employeeId);
    this.assertCanShareCode(row);

    const phone = row.user?.mobilePhone;
    if (!phone || !isValidMobilePhone(phone)) {
      throw new BadRequestException('Colaborador sem celular válido cadastrado.');
    }

    const enrollmentCode = await this.enrollmentCodeFor(company);

    const smsResult = await this.sms.sendEmployeeEnrollmentCode({
      to: phone,
      employeeName: row.user.name,
      companyName: company.tradeName || company.legalName,
      enrollmentCode,
    });

    if (!smsResult.sent) {
      throw new BadRequestException(
        smsResult.reason ??
          'Não foi possível enviar o SMS. Use e-mail ou copie o código manualmente.',
      );
    }

    await this.markCodeShared(row);
    return this.toDto(row, enrollmentCode);
  }

  async updateEmployeeStatus(
    companyId: string,
    employeeId: string,
    status: CompanyEmployeeStatus,
  ): Promise<EmployeeDto> {
    const row = await this.getEmployeeOrThrow(companyId, employeeId);
    row.status = status;
    if (status === 'active' && !row.activatedAt) row.activatedAt = new Date();
    const saved = await this.employees.save(row);
    return this.toDto(saved);
  }

  /**
   * Admin corporativo: atualiza o CPF do usuário vinculado ao colaborador (chave empresa + CPF no app).
   */
  async updateEmployeeCpf(
    companyId: string,
    employeeId: string,
    cpfInput: string | null,
  ): Promise<EmployeeDto> {
    const row = await this.getEmployeeOrThrow(companyId, employeeId);
    const user = row.user;
    if (!user) {
      throw new NotFoundException('Usuário do colaborador não encontrado.');
    }

    await this.applyUserCpfUpdate(user, cpfInput);
    try {
      await this.users.save(user);
    } catch (error) {
      this.rethrowDuplicateUser(error);
    }

    return this.toDto(row);
  }

  private async applyUserCpfUpdate(user: User, cpfInput: string | null | undefined): Promise<void> {
    if (cpfInput === undefined) return;

    let cpfDigits: string | null = null;
    if (cpfInput != null && String(cpfInput).trim() !== '') {
      cpfDigits = normalizeCpf(cpfInput);
      if (!isValidCpf(cpfDigits)) {
        throw new BadRequestException('CPF inválido.');
      }
      const holder = await this.users.findOne({ where: { cpf: cpfDigits } });
      if (holder && holder.id !== user.id) {
        throw new ConflictException('CPF já cadastrado em outro usuário.');
      }
    }

    user.cpf = cpfDigits;
  }

  /**
   * Portal corporativo: corrige nome, e-mail, celular e CPF antes da ativação no app
   * (código da empresa + CPF). Apenas colaboradores Cadastrado ou Convite enviado.
   */
  async updateEmployeeProfile(
    companyId: string,
    employeeId: string,
    input: {
      name?: string;
      email?: string;
      cpf?: string | null;
      mobilePhone?: string;
    },
  ): Promise<EmployeeDto> {
    const row = await this.getEmployeeOrThrow(companyId, employeeId);
    const user = row.user;
    if (!user) {
      throw new NotFoundException('Usuário do colaborador não encontrado.');
    }

    if (row.status !== 'pending' && row.status !== 'invited') {
      throw new BadRequestException(
        'Só é possível editar dados de colaboradores com status Cadastrado ou Convite enviado.',
      );
    }

    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) {
        throw new BadRequestException('Informe o nome do colaborador.');
      }
      user.name = name;
    }

    if (input.email !== undefined) {
      const email = input.email.toLowerCase().trim();
      if (!email || !email.includes('@')) {
        throw new BadRequestException('Informe um e-mail válido do colaborador.');
      }
      const byEmail = await this.users.findOne({ where: { email } });
      if (byEmail && byEmail.id !== user.id) {
        throw new ConflictException('Já existe um usuário com este e-mail.');
      }
      user.email = email;
    }

    if (input.mobilePhone !== undefined) {
      const mobilePhone = normalizeMobilePhone(input.mobilePhone);
      if (!isValidMobilePhone(mobilePhone)) {
        throw new BadRequestException('Informe um celular válido do colaborador.');
      }
      const byPhone = await this.users.findOne({ where: { mobilePhone } });
      if (byPhone && byPhone.id !== user.id) {
        throw new ConflictException('Já existe um usuário com este celular.');
      }
      user.mobilePhone = mobilePhone;
    }

    await this.applyUserCpfUpdate(user, input.cpf);

    try {
      await this.users.save(user);
    } catch (error) {
      this.rethrowDuplicateUser(error);
    }

    return this.toDto(row);
  }

  async resendInvite(company: Company, employeeId: string): Promise<EmployeeDto> {
    return this.sendInviteEmail(company, employeeId);
  }

  /**
   * Remove apenas o vínculo empresa ↔ usuário (linha em acaf_company_employees e convites legados).
   * O cadastro em acaf_users (CPF, e-mail, etc.) permanece para reaproveitamento no próximo onboarding.
   */
  async removeEmployee(companyId: string, employeeId: string): Promise<void> {
    const row = await this.getEmployeeOrThrow(companyId, employeeId);
    await this.invites.delete({ employeeId: row.id });
    await this.employees.remove(row);
  }

  /**
   * Admin: desvincula da empresa e limpa dados de uso no partner store (connect, check-ins, diárias).
   * Não apaga o usuário em acaf_users — só encerra o vínculo corporativo e a “conta” de uso no app.
   */
  async forceRemoveEmployeeFromCompany(
    companyId: string,
    employeeId: string,
  ): Promise<{ ok: true; purgedConnectData: boolean }> {
    const row = await this.employees.findOne({
      where: { id: employeeId, companyId },
      relations: ['user'],
    });
    if (!row) {
      throw new NotFoundException('Colaborador não encontrado nesta empresa.');
    }

    const user = row.user;
    let purgedConnectData = false;
    if (user) {
      purgedConnectData = purgeConnectDataForUserIdentity({
        name: user.name,
        email: user.email,
        cpf: user.cpf,
      });
    }

    await this.removeEmployee(companyId, employeeId);
    return { ok: true, purgedConnectData };
  }

  /**
   * Portal corporativo: cancela cadastro/convite ainda não ativado e tira a pessoa da lista.
   * Colaborador já ativo precisa ser inativado, não removido por aqui.
   */
  async cancelEmployeeInvite(companyId: string, employeeId: string): Promise<void> {
    const row = await this.getEmployeeOrThrow(companyId, employeeId);
    if (row.status !== 'pending' && row.status !== 'invited') {
      throw new BadRequestException(
        'Só é possível remover cadastros que ainda não foram ativados. Inative o colaborador se ele já usa o benefício.',
      );
    }
    await this.invites.delete({ employeeId: row.id });
    await this.employees.remove(row);
  }

  async removeAllForCompany(companyId: string): Promise<void> {
    await this.invites.delete({ companyId });
    await this.employees.delete({ companyId });
  }

  /** Legado — ativação por link individual foi substituída pelo código no app. */
  async getInvitePreview(token: string) {
    const invite = await this.invites.findOne({
      where: { token },
      relations: ['company', 'employee', 'employee.user'],
    });
    if (!invite || invite.acceptedAt) {
      throw new NotFoundException('Convite inválido ou já utilizado.');
    }
    if (invite.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Convite expirado.');
    }

    const enrollmentCode = await this.access.ensureEnrollmentCode(invite.company);

    return {
      email: invite.email,
      companyName: invite.company.tradeName || invite.company.legalName,
      expiresAt: invite.expiresAt.toISOString(),
      enrollmentCode,
      useApp: true,
      message:
        'A ativação agora é feita no aplicativo: abra Minha conta e informe o código de adesão da empresa.',
      suggestions: {
        name: invite.employee.user?.name?.trim() || undefined,
        cpf: invite.employee.user?.cpf ? formatCpf(invite.employee.user.cpf) : undefined,
        mobilePhone: invite.employee.user?.mobilePhone
          ? formatMobilePhone(invite.employee.user.mobilePhone)
          : undefined,
      },
    };
  }

  private async findEmployeeRowByCompanyAndCpf(
    companyId: string,
    cpfDigits: string,
  ): Promise<CompanyEmployee | null> {
    if (!cpfDigits) return null;
    return (
      (await this.employees
        .createQueryBuilder('employee')
        .innerJoinAndSelect('employee.user', 'user')
        .where('employee.companyId = :companyId', { companyId })
        .andWhere('user.cpf = :cpf', { cpf: cpfDigits })
        .getOne()) ?? null
    );
  }

  private resolveConnectMemberForEmployeeUser(user: User): ReturnType<typeof findConnectMemberForPlatformUser> {
    if (!user) return undefined;
    const store = loadStore();
    return findConnectMemberForPlatformUser(store, {
      id: user.id,
      name: user.name ?? '',
      email: user.email ?? '',
      cpf: user.cpf,
    });
  }

  private async relinkEmployeeUserIdIfNeeded(
    row: CompanyEmployee,
    cpfDigits: string,
    platformUserId?: string,
  ): Promise<void> {
    const platformId = platformUserId?.trim();
    if (!platformId || platformId === row.userId) return;

    const platformUser = await this.users.findOne({ where: { id: platformId } });
    if (!platformUser) return;

    const platformCpf = platformUser.cpf ? normalizeCpf(platformUser.cpf) : '';
    if (platformCpf && platformCpf === cpfDigits) {
      row.userId = platformId;
      return;
    }

    const hrUser = row.user;
    const hrCpf = hrUser?.cpf ? normalizeCpf(hrUser.cpf) : '';
    if (hrCpf && hrCpf === cpfDigits && !platformCpf) {
      row.userId = platformId;
    }
  }

  /**
   * Sincroniza colaborador pendente quando o titular já está ativo no Movly (app).
   * Usado em listagem corporativa, /member/auth/me e pós check-in.
   */
  async reconcilePendingEmployeesForPlatformUser(user: User): Promise<void> {
    const cpfDigits = user.cpf ? normalizeCpf(user.cpf) : '';
    if (!cpfDigits) return;

    const rows = await this.employees
      .createQueryBuilder('employee')
      .innerJoinAndSelect('employee.user', 'user')
      .innerJoinAndSelect('employee.company', 'company')
      .where('user.cpf = :cpf', { cpf: cpfDigits })
      .getMany();

    const store = loadStore();
    const member = findConnectMemberForPlatformUser(store, {
      id: user.id,
      name: user.name,
      email: user.email,
      cpf: user.cpf,
    });
    if (!member?.active) return;

    for (const row of rows) {
      const company = row.company;
      if (!company || row.status === 'inactive') continue;
      const matchesCompany =
        !member.companyName?.trim() || this.companyNameMatches(company, member.companyName);
      if (!matchesCompany) continue;
      await this.completeAppEnrollmentActivation(company.id, cpfDigits, {
        platformUserId: user.id,
      });
    }
  }

  private async tryReconcileEmployeeActivation(company: Company, row: CompanyEmployee): Promise<void> {
    if (row.status !== 'invited' && row.status !== 'pending') return;
    const hrUser = row.user;
    if (!hrUser) return;

    const cpfDigits = hrUser.cpf ? normalizeCpf(hrUser.cpf) : '';
    if (!cpfDigits) return;

    let member = this.resolveConnectMemberForEmployeeUser(hrUser);
    if (!member?.active && cpfDigits) {
      const store = loadStore();
      const byCpf = store.connectMembers?.find(
        (m) =>
          m.active &&
          m.holderCpf &&
          normalizeCpf(m.holderCpf) === cpfDigits &&
          (!m.companyName?.trim() || this.companyNameMatches(company, m.companyName)),
      );
      if (byCpf) member = byCpf;
    }

    if (!member?.active) return;

    const platformUserId =
      member.userId?.trim() ||
      (await this.users.findOne({ where: { cpf: cpfDigits } }))?.id;
    await this.completeAppEnrollmentActivation(company.id, cpfDigits, {
      platformUserId,
    });
  }

  /**
   * Valida CPF do colaborador na lista da empresa antes de liberar o código no app.
   */
  async verifyAppEnrollmentActivation(
    companyId: string,
    cpfInput: string,
  ): Promise<{ collaboratorName: string; email?: string }> {
    const cpfDigits = normalizeCpf(cpfInput);
    if (!cpfDigits || !isValidCpf(cpfDigits)) {
      throw new BadRequestException(
        'Informe um CPF válido cadastrado pelo RH da sua empresa.',
      );
    }

    const row = await this.findEmployeeRowByCompanyAndCpf(companyId, cpfDigits);

    if (!row?.user) {
      throw new BadRequestException(
        'CPF não consta na lista da empresa para este código. Confira o código e o CPF com o RH.',
      );
    }

    if (row.status === 'inactive') {
      throw new BadRequestException(
        'Seu cadastro corporativo está inativo. Fale com o RH da sua empresa.',
      );
    }

    const collaboratorName = row.user.name?.trim() || 'Colaborador';
    const email = row.user.email?.trim().toLowerCase();
    return {
      collaboratorName,
      email: email && email.includes('@') ? email : undefined,
    };
  }

  /**
   * Confirma adesão no app (signup/login com código) e promove colaborador de pending/invited → active.
   */
  async completeAppEnrollmentActivation(
    companyId: string,
    cpfInput: string,
    options?: { platformUserId?: string },
  ): Promise<{ collaboratorName: string; email?: string }> {
    const validated = await this.verifyAppEnrollmentActivation(companyId, cpfInput);
    const cpfDigits = normalizeCpf(cpfInput);

    const row = await this.findEmployeeRowByCompanyAndCpf(companyId, cpfDigits);
    if (!row) return validated;

    let changed = false;
    if (row.status !== 'active' && row.status !== 'inactive') {
      row.status = 'active';
      if (!row.activatedAt) row.activatedAt = new Date();
      changed = true;
    }

    const prevUserId = row.userId;
    await this.relinkEmployeeUserIdIfNeeded(row, cpfDigits, options?.platformUserId);
    if (row.userId !== prevUserId) changed = true;

    if (changed) await this.employees.save(row);

    return validated;
  }

  /** Legado — redireciona fluxo ao código compartilhado no app. */
  async acceptInvite(token: string, input: { password: string; cpf: string; name?: string }) {
    const invite = await this.invites.findOne({
      where: { token },
      relations: ['company', 'employee', 'employee.user'],
    });
    if (!invite || invite.acceptedAt) {
      throw new NotFoundException('Convite inválido ou já utilizado.');
    }
    if (invite.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Convite expirado.');
    }

    const enrollmentCode = await this.access.ensureEnrollmentCode(invite.company);

    throw new BadRequestException(
      `Use o aplicativo (Minha conta) com o código de adesão da empresa: ${enrollmentCode}`,
    );
  }
}
