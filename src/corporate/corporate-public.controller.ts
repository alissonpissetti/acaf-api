import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PublicInvoiceCheckoutCreditCardBody } from './corporate-invoice-checkout.service';
import { ApiTags } from '@nestjs/swagger';
import { CorporateInvoiceCheckoutService } from './corporate-invoice-checkout.service';

@ApiTags('Corporativo (público)')
@Controller('corporate/public')
export class CorporatePublicController {
  constructor(private readonly invoiceCheckout: CorporateInvoiceCheckoutService) {}

  /** Checkout público da fatura mensal — pagamento no portal corporativo (acaf-corporate). */
  @Get('invoice-checkout/:token')
  getInvoiceCheckout(@Param('token') token: string) {
    return this.invoiceCheckout.getPublicCheckout(token);
  }

  /** Extrato de colaboradores e check-ins do mês da fatura (checkout público). */
  @Get('invoice-checkout/:token/usage')
  getInvoiceCheckoutUsage(@Param('token') token: string) {
    return this.invoiceCheckout.getPublicCheckoutUsage(token);
  }

  /** Define cartão, PIX ou boleto e gera a cobrança Asaas nesta conta. */
  @Post('invoice-checkout/:token/payment-method')
  selectInvoiceCheckoutPaymentMethod(
    @Param('token') token: string,
    @Body() body: { billingType?: string },
  ) {
    return this.invoiceCheckout.selectPublicCheckoutBillingType(token, body.billingType ?? '');
  }

  @Get('invoice-checkout/:token/employees/:employeeId/check-ins')
  getInvoiceCheckoutEmployeeCheckIns(
    @Param('token') token: string,
    @Param('employeeId') employeeId: string,
  ) {
    return this.invoiceCheckout.getPublicEmployeeCheckIns(token, employeeId);
  }

  @Post('invoice-checkout/:token/pay-credit-card')
  payInvoiceCheckoutCreditCard(
    @Param('token') token: string,
    @Body() body: PublicInvoiceCheckoutCreditCardBody,
    @Req() req: Request,
  ) {
    return this.invoiceCheckout.payPublicCheckoutCreditCard(token, body, clientIp(req));
  }
}

function clientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].split(',')[0].trim();
  }
  return req.socket?.remoteAddress?.trim() || '127.0.0.1';
}