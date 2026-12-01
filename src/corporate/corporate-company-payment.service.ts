import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AsaasClient } from '../asaas/asaas.client';
import { resolveAsaasRemoteIp } from '../asaas/connect-card-input';
import { Company } from './company.entity';
import { CompanyPaymentMethod } from './company-payment-method.entity';
import { CorporateAccessService } from './corporate-access.service';
import type { PublicInvoiceCheckoutCreditCardBody } from './corporate-invoice-checkout.service';

function asaasApiUrl(config: ConfigService): string {
  return (
    config.get<string>('ASAAS_API_URL')?.trim() ||
    config.get<string>('ASAAS_API_BASE_URL')?.trim() ||
    'https://api-sandbox.asaas.com/v3'
  );
}

function asaasBaseLabel(config: ConfigService): string {
  return asaasApiUrl(config).includes('sandbox') ? 'Sandbox' : 'Produção';
}

function asaasKeyLooksSandbox(config: ConfigService): boolean {
  const key = config.get<string>('ASAAS_API_KEY')?.trim() ?? '';
  return key.includes('_hmlg_');
}

function clarifyAsaasTokenizeError(config: ConfigService, message: string): string {
  const normalized = message.toLowerCase();
  if (
    normalized.includes('permissão') ||
    normalized.includes('permissao') ||
    normalized.includes('gerente de contas')
  ) {
    const env = asaasBaseLabel(config);
    const url = asaasApiUrl(config);
    const mismatch =
      env === 'Produção' && asaasKeyLooksSandbox(config)
        ? ' A chave parece ser de Sandbox, mas ASAAS_API_URL aponta para produção — corrija o par URL/chave.'
        : '';
    const sandboxSteps =
      'No sandbox.asaas.com: Menu do usuário → Minha conta → Configurações → Sandbox → habilite ' +
      '"Tokenização de cartão". A chave em ASAAS_API_KEY deve ser da mesma conta sandbox, com ' +
      'ASAAS_API_URL=https://api-sandbox.asaas.com/v3.';
    const prodSteps =
      'Em produção a tokenização só funciona após habilitação comercial com o Asaas (a mensagem sobre gerente de contas é deles).';
    return (
      `O Asaas recusou a tokenização (ambiente atual: ${env}, base ${url}).${mismatch} ` +
      `A documentação de tokenização no Sandbox aplica-se a api-sandbox.asaas.com; em Produção o Asaas exige habilitação comercial (mensagem sobre gerente de contas). ` +
      `${env === 'Sandbox' ? sandboxSteps : prodSteps} ` +
      `Retorno: ${message}`
    );
  }
  return message;
}

export type CompanyPaymentMethodDto = {
  id: string;
  holderName: string;
  lastFourDigits: string;
  brand: string | null;
  expiryMonth: string;
  expiryYear: string;
  isDefault: boolean;
  isExpired: boolean;
  createdAt: string;
};

export type SaveCompanyPaymentMethodBody = PublicInvoiceCheckoutCreditCardBody;

function normalizeExpiryYear(year: string): string {
  const digits = year.replace(/\D/g, '');
  if (digits.length === 2) return `20${digits}`;
  return digits;
}

export function inferCardBrand(number: string): string | null {
  const n = number.replace(/\D/g, '');
  if (n.startsWith('4')) return 'Visa';
  if (/^5[1-5]/.test(n)) return 'Mastercard';
  if (/^3[47]/.test(n)) return 'Amex';
  if (/^(636368|636369|504175|451416|509059|509064|5067|4576)/.test(n)) return 'Elo';
  if (/^(606282|3841)/.test(n)) return 'Hipercard';
  if (/^3(?:0[0-5]|[68])/.test(n)) return 'Diners';
  if (/^6(?:011|5)/.test(n)) return 'Discover';
  if (/^35/.test(n)) return 'JCB';
  if (/^(6042|6043|589)/.test(n)) return 'Cabal';
  if (/^50/.test(n)) return 'Aura';
  return null;
}

export function isCardExpiryValid(expiryMonth: string, expiryYear: string): boolean {
  const m = Number(expiryMonth);
  const y = Number(normalizeExpiryYear(expiryYear));
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2000) {
    return false;
  }
  const now = new Date();
  const currentY = now.getFullYear();
  const currentM = now.getMonth() + 1;
  return y > currentY || (y === currentY && m >= currentM);
}

@Injectable()
export class CorporateCompanyPaymentService {
  constructor(
    @InjectRepository(CompanyPaymentMethod)
    private readonly methods: Repository<CompanyPaymentMethod>,
    private readonly access: CorporateAccessService,
    private readonly asaas: AsaasClient,
    private readonly config: ConfigService,
  ) {}

  private toDto(row: CompanyPaymentMethod): CompanyPaymentMethodDto {
    return {
      id: row.id,
      holderName: row.holderName,
      lastFourDigits: row.lastFourDigits,
      brand: row.brand,
      expiryMonth: row.expiryMonth,
      expiryYear: row.expiryYear,
      isDefault: row.isDefault,
      isExpired: !isCardExpiryValid(row.expiryMonth, row.expiryYear),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listForCompany(companyId: string): Promise<CompanyPaymentMethodDto[]> {
    const rows = await this.methods.find({
      where: { companyId },
      order: { isDefault: 'DESC', createdAt: 'DESC' },
    });
    return rows.map((r) => this.toDto(r));
  }

  async findValidMethod(companyId: string, methodId: string): Promise<CompanyPaymentMethod> {
    const row = await this.methods.findOne({ where: { id: methodId, companyId } });
    if (!row) throw new NotFoundException('Cartão não encontrado.');
    if (!isCardExpiryValid(row.expiryMonth, row.expiryYear)) {
      throw new BadRequestException('Cartão expirado. Cadastre outro no painel corporativo.');
    }
    return row;
  }

  async getDefaultValid(companyId: string): Promise<CompanyPaymentMethod | null> {
    const rows = await this.methods.find({
      where: { companyId, isDefault: true },
      order: { createdAt: 'DESC' },
      take: 1,
    });
    const row = rows[0];
    if (!row) return null;
    if (!isCardExpiryValid(row.expiryMonth, row.expiryYear)) return null;
    return row;
  }

  async saveTokenizedCard(
    company: Company,
    customerId: string,
    token: string,
    meta: {
      holderName: string;
      lastFourDigits: string;
      brand: string | null;
      expiryMonth: string;
      expiryYear: string;
      setAsDefault?: boolean;
    },
  ): Promise<CompanyPaymentMethod> {
    const expiryMonth = meta.expiryMonth.padStart(2, '0');
    const expiryYear = normalizeExpiryYear(meta.expiryYear);
    if (!isCardExpiryValid(expiryMonth, expiryYear)) {
      throw new BadRequestException('Cartão já vencido.');
    }

    let row = await this.methods.findOne({
      where: { companyId: company.id, creditCardToken: token },
    });
    if (!row) {
      row = this.methods.create({
        companyId: company.id,
        creditCardToken: token,
        holderName: meta.holderName.trim(),
        lastFourDigits: meta.lastFourDigits,
        brand: meta.brand,
        expiryMonth,
        expiryYear,
        isDefault: meta.setAsDefault !== false,
      });
    } else {
      row.holderName = meta.holderName.trim();
      row.lastFourDigits = meta.lastFourDigits;
      row.brand = meta.brand;
      row.expiryMonth = expiryMonth;
      row.expiryYear = expiryYear;
      if (meta.setAsDefault !== false) row.isDefault = true;
    }

    const setDefault = meta.setAsDefault !== false;
    if (setDefault) {
      await this.methods.update({ companyId: company.id }, { isDefault: false });
      row.isDefault = true;
    }

    return this.methods.save(row);
  }

  async tokenizeAndSave(
    company: Company,
    customerId: string,
    body: SaveCompanyPaymentMethodBody,
    remoteIp: string,
    setAsDefault = true,
  ): Promise<CompanyPaymentMethodDto> {
    if (!this.asaas.isConfigured()) {
      throw new BadRequestException('Gateway de pagamento indisponível.');
    }

    const holderName = body.holderName?.trim();
    const number = body.number?.replace(/\D/g, '') ?? '';
    const expiryMonth = body.expiryMonth?.replace(/\D/g, '').padStart(2, '0') ?? '';
    let expiryYear = normalizeExpiryYear(body.expiryYear ?? '');
    const ccv = body.ccv?.replace(/\D/g, '') ?? '';

    if (!holderName || !number || !expiryMonth || !expiryYear || !ccv) {
      throw new BadRequestException('Preencha os dados do cartão.');
    }
    if (!isCardExpiryValid(expiryMonth, expiryYear)) {
      throw new BadRequestException('Validade do cartão inválida ou vencida.');
    }

    const holderInfo = this.holderInfoForTokenize(company, body);
    let creditCardToken: string;
    try {
      const tokenized = await this.asaas.tokenizeCreditCard({
        customerId,
        creditCard: {
          holderName,
          number,
          expiryMonth,
          expiryYear,
          ccv,
        },
        creditCardHolderInfo: holderInfo,
        remoteIp: resolveAsaasRemoteIp(this.config, remoteIp),
      });
      creditCardToken = tokenized.creditCardToken;
    } catch (error) {
      let raw = 'Falha ao tokenizar cartão.';
      if (error instanceof BadRequestException) {
        const res = error.getResponse();
        if (typeof res === 'string') raw = res;
        else if (res && typeof res === 'object' && 'message' in res) {
          const msg = (res as { message?: string | string[] }).message;
          raw = Array.isArray(msg) ? msg.join(' ') : String(msg ?? error.message);
        } else {
          raw = error.message;
        }
      } else if (error instanceof Error) {
        raw = error.message;
      }
      throw new BadRequestException(clarifyAsaasTokenizeError(this.config, raw));
    }

    const saved = await this.saveTokenizedCard(company, customerId, creditCardToken, {
      holderName,
      lastFourDigits: number.slice(-4),
      brand: inferCardBrand(number),
      expiryMonth,
      expiryYear,
      setAsDefault,
    });
    return this.toDto(saved);
  }

  async removeMethod(companyId: string, methodId: string): Promise<void> {
    const row = await this.methods.findOne({ where: { id: methodId, companyId } });
    if (!row) throw new NotFoundException('Cartão não encontrado.');
    await this.methods.remove(row);
    if (row.isDefault) {
      const [next] = await this.methods.find({
        where: { companyId },
        order: { createdAt: 'DESC' },
        take: 1,
      });
      if (next) {
        next.isDefault = true;
        await this.methods.save(next);
      }
    }
  }

  async setDefault(companyId: string, methodId: string): Promise<CompanyPaymentMethodDto> {
    const row = await this.findValidMethod(companyId, methodId);
    await this.methods.update({ companyId }, { isDefault: false });
    row.isDefault = true;
    return this.toDto(await this.methods.save(row));
  }

  holderInfoForTokenize(
    company: Company,
    body: Pick<
      SaveCompanyPaymentMethodBody,
      'holderName' | 'holderEmail' | 'holderCpfCnpj' | 'holderPhone' | 'postalCode' | 'addressNumber'
    >,
  ) {
    const postalCode =
      body.postalCode?.replace(/\D/g, '').trim() ||
      this.config.get<string>('ASAAS_DEFAULT_POSTAL_CODE')?.trim() ||
      '01310100';
    const addressNumber =
      body.addressNumber?.trim() ||
      this.config.get<string>('ASAAS_DEFAULT_ADDRESS_NUMBER')?.trim() ||
      '100';
    const cnpj = (company.cnpj ?? '').replace(/\D/g, '');
    const cpfCnpj = (body.holderCpfCnpj ?? cnpj).replace(/\D/g, '');
    if (cpfCnpj.length !== 11 && cpfCnpj.length !== 14) {
      throw new BadRequestException('CNPJ/CPF do titular inválido.');
    }
    const email =
      body.holderEmail?.trim() ||
      company.email?.trim() ||
      `financeiro+${company.id.slice(0, 8)}@corporate.movly.local`;
    const phone = (body.holderPhone ?? company.phone ?? '')
      .replace(/\D/g, '')
      .slice(0, 11);
    if (phone.length < 10) {
      throw new BadRequestException('Telefone do titular é obrigatório.');
    }
    const name = body.holderName?.trim();
    if (!name) {
      throw new BadRequestException('Nome do titular é obrigatório.');
    }
    return {
      name,
      email,
      cpfCnpj,
      postalCode,
      addressNumber,
      phone,
      mobilePhone: phone,
    };
  }

  async ensureAsaasCustomerForCompany(company: Company): Promise<string> {
    const externalReference = `corporate_company:${company.id}`;
    const existing = await this.asaas.findCustomerByExternalReference(externalReference);
    if (existing?.id) return existing.id;

    const name = company.tradeName?.trim() || company.legalName;
    const cnpj = (company.cnpj ?? '').replace(/\D/g, '');
    if (!cnpj || cnpj.length !== 14) {
      throw new BadRequestException(
        'Cadastre o CNPJ da empresa antes de salvar um cartão.',
      );
    }
    const email =
      company.email?.trim() ||
      `financeiro+${company.id.slice(0, 8)}@corporate.movly.local`;
    const phone = (company.phone ?? '').replace(/\D/g, '').slice(0, 11) || '11999999999';

    const created = await this.asaas.createCustomer({
      name,
      cpfCnpj: cnpj,
      email,
      phone,
      externalReference,
    });
    return created.id;
  }
}