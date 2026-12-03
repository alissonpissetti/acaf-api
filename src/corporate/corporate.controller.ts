import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { CorporateAccessService } from './corporate-access.service';
import { CorporateCompaniesService } from './corporate-companies.service';
import { CorporateEmployeesService, type EmployeeDto } from './corporate-employees.service';
import { CorporateInvoicesService } from './corporate-invoices.service';
import {
  CorporateCompanyPaymentService,
  type SaveCompanyPaymentMethodBody,
} from './corporate-company-payment.service';
import type { PublicInvoiceCheckoutCreditCardBody } from './corporate-invoice-checkout.service';
import { CorporateJwtAuthGuard } from '../corporate-auth/corporate-jwt-auth.guard';
import { currentMonthKey } from './corporate-domain';
import { CorporateBenefitPolicyService } from './corporate-benefit-policy.service';
import { CorporateBenefitAsaasSyncService } from './corporate-benefit-asaas-sync.service';

type CorpRequest = Request & {
  user: { userId: string; companyIds: string[]; companyId: string };
};

@ApiTags('Corporativo')
@ApiBearerAuth('corporate-jwt')
@Controller('corporate')
export class CorporateController {
  constructor(
    private readonly access: CorporateAccessService,
    private readonly employees: CorporateEmployeesService,
    private readonly invoices: CorporateInvoicesService,
    private readonly companies: CorporateCompaniesService,
    private readonly paymentMethods: CorporateCompanyPaymentService,
    private readonly benefitPolicy: CorporateBenefitPolicyService,
    private readonly benefitAsaasSync: CorporateBenefitAsaasSyncService,
  ) {}

  private clientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    if (Array.isArray(forwarded) && forwarded[0]) {
      return forwarded[0].split(',')[0].trim();
    }
    return req.socket?.remoteAddress?.trim() || '127.0.0.1';
  }

  private async companyFromReq(req: CorpRequest) {
    return this.access.assertCompanyAccess(req.user.userId, req.user.companyId);
  }

  @Get('enrollment-code')
  @UseGuards(CorporateJwtAuthGuard)
  async getEnrollmentCode(@Req() req: CorpRequest) {
    const company = await this.companyFromReq(req);
    return this.employees.getEnrollmentCode(company);
  }

  @Get('benefit-policy')
  @UseGuards(CorporateJwtAuthGuard)
  async getBenefitPolicy(@Req() req: CorpRequest) {
    const company = await this.companyFromReq(req);
    return this.benefitPolicy.getPolicySummary(company.id);
  }

  @Post('benefit-schedule')
  @UseGuards(CorporateJwtAuthGuard)
  async createBenefitSchedule(
    @Req() req: CorpRequest,
    @Body() body: { effectiveMonth: string; amountPerEmployee: number },
  ) {
    const company = await this.companyFromReq(req);
    const effectiveMonth = String(body.effectiveMonth ?? '').trim();
    const amountPerEmployee = Number(body.amountPerEmployee);
    if (!effectiveMonth) {
      throw new BadRequestException('Informe a competência de início (AAAA-MM).');
    }
    if (!Number.isFinite(amountPerEmployee)) {
      throw new BadRequestException('Informe o valor por colaborador.');
    }
    const row = await this.benefitPolicy.createSchedule(
      company.id,
      effectiveMonth,
      amountPerEmployee,
      req.user.userId,
    );
    await this.benefitAsaasSync.syncCompanyMembersAfterPolicyChange(company.id, effectiveMonth);
    const summary = await this.benefitPolicy.getPolicySummary(company.id);
    return {
      ok: true,
      schedule: {
        id: row.id,
        effectiveMonth: row.effectiveMonth,
        amountPerEmployee: Number(row.amountPerEmployee),
        createdAt: row.createdAt.toISOString(),
      },
      policy: summary,
    };
  }

  @Get('employees')
  @UseGuards(CorporateJwtAuthGuard)
  async listEmployees(@Req() req: CorpRequest) {
    const company = await this.companyFromReq(req);
    return this.employees.listEmployees(company.id);
  }

  /** Relatório mensal: check-ins de assinantes e diárias por colaborador e visão agregada por plano. */
  @Get('employees/usage-report')
  @UseGuards(CorporateJwtAuthGuard)
  async getEmployeesUsageReport(
    @Req() req: CorpRequest,
    @Query('monthKey') monthKey?: string,
  ) {
    const company = await this.companyFromReq(req);
    const mk = (monthKey ?? '').trim() || currentMonthKey();
    return this.employees.getEmployeesUsageReport(company.id, mk);
  }

  /** Importação em lote (até 500 linhas). Mesmas validações de POST employees; duplicatas são ignoradas. */
  @Post('employees/bulk')
  @UseGuards(CorporateJwtAuthGuard)
  async addEmployeesBulk(
    @Req() req: CorpRequest,
    @Body()
    body: {
      employees: Array<{ name: string; email: string; cpf?: string; mobilePhone: string }>;
    },
  ) {
    const company = await this.companyFromReq(req);
    return this.employees.addEmployeesBulk(company, body?.employees ?? []);
  }

  @Post('employees')
  @UseGuards(CorporateJwtAuthGuard)
  async addEmployee(
    @Req() req: CorpRequest,
    @Body() body: { name: string; email: string; cpf?: string; mobilePhone: string },
  ) {
    const company = await this.companyFromReq(req);
    return this.employees.addEmployee(company, body);
  }

  @Patch('employees/:id')
  @UseGuards(CorporateJwtAuthGuard)
  async patchEmployee(
    @Req() req: CorpRequest,
    @Param('id') id: string,
    @Body()
    body: {
      status?: 'active' | 'inactive';
      name?: string;
      email?: string;
      cpf?: string | null;
      mobilePhone?: string;
    },
  ) {
    const company = await this.companyFromReq(req);
    const hasProfileFields =
      body.name !== undefined ||
      body.email !== undefined ||
      body.cpf !== undefined ||
      body.mobilePhone !== undefined;

    let dto: EmployeeDto | null = null;

    if (hasProfileFields) {
      dto = await this.employees.updateEmployeeProfile(company.id, id, {
        name: body.name,
        email: body.email,
        cpf: body.cpf,
        mobilePhone: body.mobilePhone,
      });
    }

    if (body.status) {
      dto = await this.employees.updateEmployeeStatus(company.id, id, body.status);
    }

    if (!dto) {
      throw new BadRequestException('Nenhuma alteração informada.');
    }

    return dto;
  }

  @Delete('employees/:id')
  @UseGuards(CorporateJwtAuthGuard)
  async removeEmployee(@Req() req: CorpRequest, @Param('id') id: string) {
    const company = await this.companyFromReq(req);
    await this.employees.cancelEmployeeInvite(company.id, id);
    return { ok: true };
  }

  @Get('employees/:id/invite-link')
  @UseGuards(CorporateJwtAuthGuard)
  async getInviteLink(@Req() req: CorpRequest, @Param('id') id: string) {
    const company = await this.companyFromReq(req);
    return this.employees.getInviteLink(company, id);
  }

  /** Histórico de uso (check-ins de assinantes + diárias vinculadas à empresa) e situação de cobrança no mês. */
  @Get('employees/:id/usage')
  @UseGuards(CorporateJwtAuthGuard)
  async getEmployeeUsage(@Req() req: CorpRequest, @Param('id') id: string) {
    const company = await this.companyFromReq(req);
    return this.employees.getEmployeeUsage(company.id, id);
  }

  @Post('employees/:id/send-invite-email')
  @UseGuards(CorporateJwtAuthGuard)
  async sendInviteEmail(@Req() req: CorpRequest, @Param('id') id: string) {
    const company = await this.companyFromReq(req);
    return this.employees.sendInviteEmail(company, id);
  }

  @Post('employees/:id/send-invite-sms')
  @UseGuards(CorporateJwtAuthGuard)
  async sendInviteSms(@Req() req: CorpRequest, @Param('id') id: string) {
    const company = await this.companyFromReq(req);
    return this.employees.sendInviteSms(company, id);
  }

  @Post('employees/:id/resend-invite')
  @UseGuards(CorporateJwtAuthGuard)
  async resendInvite(@Req() req: CorpRequest, @Param('id') id: string) {
    const company = await this.companyFromReq(req);
    return this.employees.resendInvite(company, id);
  }

  @Get('payment-methods')
  @UseGuards(CorporateJwtAuthGuard)
  async listPaymentMethods(@Req() req: CorpRequest) {
    const company = await this.companyFromReq(req);
    return this.paymentMethods.listForCompany(company.id);
  }

  /** Cadastra cartão tokenizado para recorrência (não cobra nesta etapa). */
  @Post('payment-methods')
  @UseGuards(CorporateJwtAuthGuard)
  async addPaymentMethod(
    @Req() req: CorpRequest,
    @Body() body: SaveCompanyPaymentMethodBody,
  ) {
    const company = await this.companyFromReq(req);
    const customerId = await this.paymentMethods.ensureAsaasCustomerForCompany(company);
    return this.paymentMethods.tokenizeAndSave(company, customerId, body, this.clientIp(req), true);
  }

  @Delete('payment-methods/:id')
  @UseGuards(CorporateJwtAuthGuard)
  async removePaymentMethod(@Req() req: CorpRequest, @Param('id') id: string) {
    const company = await this.companyFromReq(req);
    await this.paymentMethods.removeMethod(company.id, id);
    return { ok: true };
  }

  @Patch('payment-methods/:id/default')
  @UseGuards(CorporateJwtAuthGuard)
  async setDefaultPaymentMethod(@Req() req: CorpRequest, @Param('id') id: string) {
    const company = await this.companyFromReq(req);
    return this.paymentMethods.setDefault(company.id, id);
  }

  @Get('invoices')
  @UseGuards(CorporateJwtAuthGuard)
  async listInvoices(@Req() req: CorpRequest) {
    const company = await this.companyFromReq(req);
    return this.invoices.listInvoices(company);
  }

  @Get('invoices/:monthKey')
  @UseGuards(CorporateJwtAuthGuard)
  async getInvoice(@Req() req: CorpRequest, @Param('monthKey') monthKey: string) {
    const company = await this.companyFromReq(req);
    return this.invoices.getInvoice(company, monthKey);
  }

  @Get('invoices/:monthKey/usage')
  @UseGuards(CorporateJwtAuthGuard)
  async getInvoiceUsage(@Req() req: CorpRequest, @Param('monthKey') monthKey: string) {
    const company = await this.companyFromReq(req);
    return this.invoices.getInvoiceUsage(company, monthKey);
  }

  @Get('invoices/:monthKey/employees/:employeeId/check-ins')
  @UseGuards(CorporateJwtAuthGuard)
  async getInvoiceEmployeeCheckIns(
    @Req() req: CorpRequest,
    @Param('monthKey') monthKey: string,
    @Param('employeeId') employeeId: string,
  ) {
    const company = await this.companyFromReq(req);
    return this.employees.getEmployeeCheckInsForMonth(company.id, employeeId, monthKey);
  }

  @Get('invites/:token')
  getInvite(@Param('token') token: string) {
    return this.employees.getInvitePreview(token);
  }

  @Post('invites/:token/accept')
  acceptInvite(
    @Param('token') token: string,
    @Body() body: { password: string; cpf: string; name?: string },
  ) {
    return this.employees.acceptInvite(token, body);
  }
}
