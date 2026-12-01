import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../access-control/permissions.guard';
import { RequirePermissions } from '../access-control/require-permissions.decorator';
import { CorporateInvoiceFinanceSyncService } from './corporate-invoice-finance-sync.service';

@ApiTags('Admin · Finance')
@ApiBearerAuth('admin-jwt')
@Controller('admin/finance/corporate-invoices')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class CorporateInvoiceFinanceAdminController {
  constructor(private readonly corporateInvoiceFinance: CorporateInvoiceFinanceSyncService) {}

  /** Cria/atualiza conta a receber (e taxa gateway) para fatura corporativa já paga no Asaas. */
  @Post('sync-receivable')
  @RequirePermissions('financeiro.contas-receber.manage')
  async syncReceivable(@Body() body: { invoiceId?: string }) {
    const invoiceId = body.invoiceId?.trim();
    if (!invoiceId) {
      return { ok: false, message: 'Informe invoiceId.' };
    }
    const synced = await this.corporateInvoiceFinance.backfillReceivableForInvoice(invoiceId);
    return { ok: synced, invoiceId };
  }
}