import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Company } from '../corporate/company.entity';
import { buildCorporateCommercialSummaryVariables } from './corporate-commercial-summary';

/**
 * Catálogo de variáveis do contrato B2B (onboarding corporativo).
 * Use no HTML do admin como `{{nomeDaVariavel}}` (mesmas chaves listadas em Operação → Documentos).
 *
 * Assinatura: {{signedName}}, {{signedDocument}} (CPF), {{signedAt}} — na prévia do onboarding
 * são preenchidos com o gestor logado até a assinatura eletrônica confirmar os valores finais.
 */
export const CORPORATE_LEGAL_VARIABLE_KEYS = [
  'almLegalName',
  'almCnpj',
  'almAddress',
  'acafLegalName',
  'acafCnpj',
  'companyLegalName',
  'companyTradeName',
  'companyCnpj',
  'companyAddressFull',
  'companyEmail',
  'companyPhone',
  'signatoryQualification',
  'managerName',
  'managerEmail',
  'managerCpf',
  'contractMonth',
  'contractYear',
  'contractCity',
  'contractState',
  'documentTitle',
  'documentVersion',
  'effectiveAt',
  'signedName',
  'signedDocument',
  'signedAt',
  'summaryPlanProduct',
  'summaryBeneficiaryCount',
  'summaryMonthlyAmountPerBeneficiary',
  'summaryCompanySubsidy',
  'summaryBeneficiaryCopay',
  'summaryBillingCycle',
  'summaryDueDay',
  'summaryDepositGuarantee',
  'summaryFinancialExposureLimit',
  'summaryCurePeriod',
  'summaryBeneficiarySuspension',
  'summaryTerminationForDefault',
  'summaryNotificationChannel',
  'summaryContractDuration',
  'summaryEarlyTerminationFee',
  'summaryAcafRole',
] as const;

export type CorporateLegalVariableKey = (typeof CORPORATE_LEGAL_VARIABLE_KEYS)[number];

export type CorporateLegalTemplateVariables = Record<CorporateLegalVariableKey, string>;

export const CORPORATE_LEGAL_VARIABLE_HINTS: Record<CorporateLegalVariableKey, string> = {
  almLegalName: 'Razão social ALM LTDA.',
  almCnpj: 'CNPJ ALM',
  almAddress: 'Endereço sede ALM',
  acafLegalName: 'Razão social ACAF',
  acafCnpj: 'CNPJ ACAF',
  companyLegalName: 'Razão social da empresa contratante',
  companyTradeName: 'Nome fantasia da empresa',
  companyCnpj: 'CNPJ da empresa',
  companyAddressFull: 'Endereço completo da empresa',
  companyEmail: 'E-mail da empresa',
  companyPhone: 'Telefone da empresa',
  signatoryQualification: 'Nome, cargo e CPF do representante',
  managerName: 'Gestor (usuário logado)',
  managerEmail: 'E-mail do gestor',
  managerCpf: 'CPF do gestor',
  contractMonth: 'Mês de referência do contrato',
  contractYear: 'Ano de referência do contrato',
  contractCity: 'Cidade do foro (cabeçalho)',
  contractState: 'UF do foro',
  documentTitle: 'Título do documento publicado',
  documentVersion: 'Versão publicada',
  effectiveAt: 'Data de vigência',
  signedName: 'Preenchido na assinatura',
  signedDocument: 'CPF na assinatura',
  signedAt: 'Data da assinatura',
  summaryPlanProduct: 'Quadro-resumo: plano/produto',
  summaryBeneficiaryCount: 'Quadro-resumo: quantidade inicial de beneficiários',
  summaryMonthlyAmountPerBeneficiary: 'Quadro-resumo: valor por beneficiário/mês',
  summaryCompanySubsidy: 'Quadro-resumo: subsídio/repasse da empresa',
  summaryBeneficiaryCopay: 'Quadro-resumo: coparticipação do beneficiário',
  summaryBillingCycle: 'Quadro-resumo: ciclo de faturamento',
  summaryDueDay: 'Quadro-resumo: dia de vencimento',
  summaryDepositGuarantee: 'Quadro-resumo: caução/garantia',
  summaryFinancialExposureLimit: 'Quadro-resumo: limite de exposição financeira',
  summaryCurePeriod: 'Quadro-resumo: prazo de cura antes da suspensão',
  summaryBeneficiarySuspension: 'Quadro-resumo: suspensão dos beneficiários',
  summaryTerminationForDefault: 'Quadro-resumo: rescisão por inadimplemento',
  summaryNotificationChannel: 'Quadro-resumo: canal formal de notificações',
  summaryContractDuration: 'Quadro-resumo: prazo de vigência',
  summaryEarlyTerminationFee: 'Quadro-resumo: multa por rescisão antecipada',
  summaryAcafRole: 'Quadro-resumo: natureza da participação ACAF',
};

export function corporateLegalVariableCatalog(): Array<{ key: CorporateLegalVariableKey; hint: string }> {
  return CORPORATE_LEGAL_VARIABLE_KEYS.map((key) => ({
    key,
    hint: CORPORATE_LEGAL_VARIABLE_HINTS[key],
  }));
}

export const ALM_CONTRACTOR_LEGAL_NAME = 'A L M LTDA.';
export const ALM_CONTRACTOR_CNPJ = '68.679.868/0001-01';
export const ALM_CONTRACTOR_ADDRESS = 'Rua Natal Pedro Dalla Stella, nº 559, Curitiba/PR';
export const ACAF_INSTITUTIONAL_NAME = 'ASSOCIAÇÃO DOS CENTROS DE ATIVIDADE FÍSICA DO BRASIL – ACAF';
export const ACAF_INSTITUTIONAL_CNPJ = '27.611.345/0001-38';

const htmlPath = join(__dirname, 'corporate-onboarding-contract.default.html');

export const DEFAULT_CORPORATE_ONBOARDING_CONTRACT_TITLE =
  'Contrato B2B de Benefício Corporativo — ALM LTDA.';

export const DEFAULT_CORPORATE_ONBOARDING_CONTRACT_HTML = readFileSync(htmlPath, 'utf8');

/** Dados fictícios para pré-visualização no admin. */
export function sampleCorporateLegalVariables(): CorporateLegalTemplateVariables {
  const now = new Date();
  const month = now.toLocaleDateString('pt-BR', { month: 'long' });
  const year = String(now.getFullYear());
  const sampleCompany = {
    legalName: 'EMPRESA EXEMPLO LTDA',
    tradeName: 'Empresa Exemplo',
    email: 'rh@empresaexemplo.com.br',
    phone: '(11) 98765-4321',
  } as Company;
  const summary = buildCorporateCommercialSummaryVariables(sampleCompany, {
    beneficiaryCount: 120,
    amountPerBeneficiary: 44.9,
    subsidyMin: 10,
    subsidyMax: 300,
  });

  return {
    almLegalName: ALM_CONTRACTOR_LEGAL_NAME,
    almCnpj: ALM_CONTRACTOR_CNPJ,
    almAddress: ALM_CONTRACTOR_ADDRESS,
    acafLegalName: ACAF_INSTITUTIONAL_NAME,
    acafCnpj: ACAF_INSTITUTIONAL_CNPJ,
    companyLegalName: 'EMPRESA EXEMPLO LTDA',
    companyTradeName: 'Empresa Exemplo',
    companyCnpj: '12.345.678/0001-90',
    companyAddressFull: 'Av. Paulista, 1000 — Bela Vista, São Paulo/SP',
    companyEmail: 'rh@empresaexemplo.com.br',
    companyPhone: '(11) 98765-4321',
    signatoryQualification: 'João da Silva Santos, gestor de RH, CPF 123.456.789-09',
    managerName: 'João da Silva Santos',
    managerEmail: 'joao@empresaexemplo.com.br',
    managerCpf: '123.456.789-09',
    contractMonth: month,
    contractYear: year,
    contractCity: 'Curitiba',
    contractState: 'PR',
    documentTitle: DEFAULT_CORPORATE_ONBOARDING_CONTRACT_TITLE,
    documentVersion: '1',
    effectiveAt: now.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    }),
    signedName: 'João da Silva Santos',
    signedDocument: '123.456.789-09',
    signedAt: now.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    }),
    ...summary,
  };
}