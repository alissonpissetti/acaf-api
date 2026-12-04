import type { Company } from '../corporate/company.entity';

export type CorporateCommercialSummarySource = {
  planProduct?: string;
  beneficiaryCount?: number | null;
  amountPerBeneficiary?: number | null;
  subsidyMin?: number | null;
  subsidyMax?: number | null;
};

export type CorporateCommercialSummaryVariables = {
  summaryPlanProduct: string;
  summaryBeneficiaryCount: string;
  summaryMonthlyAmountPerBeneficiary: string;
  summaryCompanySubsidy: string;
  summaryBeneficiaryCopay: string;
  summaryBillingCycle: string;
  summaryDueDay: string;
  summaryDepositGuarantee: string;
  summaryFinancialExposureLimit: string;
  summaryCurePeriod: string;
  summaryBeneficiarySuspension: string;
  summaryTerminationForDefault: string;
  summaryNotificationChannel: string;
  summaryContractDuration: string;
  summaryEarlyTerminationFee: string;
  summaryAcafRole: string;
};

const DEFAULT_PLAN_PRODUCT =
  'Benefício corporativo Movly Empresas — gestão de elegibilidade e acesso à rede de estabelecimentos parceiros';

function formatBrl(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatBeneficiaryCount(count: number | null | undefined): string {
  if (count == null || Number.isNaN(count)) {
    return 'Conforme cadastro de colaboradores no portal Movly Empresas';
  }
  if (count <= 0) {
    return '0 (início da operação; atualização automática conforme inclusões no portal)';
  }
  return String(count);
}

function formatMonthlyAmount(amount: number | null | undefined, min?: number | null, max?: number | null): string {
  if (amount != null && Number.isFinite(amount) && amount > 0) {
    return `${formatBrl(amount)} por colaborador/mês`;
  }
  const lo = min != null && Number.isFinite(min) ? min : null;
  const hi = max != null && Number.isFinite(max) ? max : null;
  if (lo != null && hi != null && lo !== hi) {
    return `Faixa de ${formatBrl(lo)} a ${formatBrl(hi)} por colaborador/mês (conforme política vigente)`;
  }
  if (lo != null) {
    return `A partir de ${formatBrl(lo)} por colaborador/mês`;
  }
  return 'Conforme política de benefício e proposta comercial vigente';
}

function formatCompanySubsidy(
  amount: number | null | undefined,
  min?: number | null,
  max?: number | null,
): string {
  if (amount != null && Number.isFinite(amount) && amount > 0) {
    let line = `Repasse corporativo de ${formatBrl(amount)} por colaborador ativo/mês`;
    if (min != null && max != null && (amount < min || amount > max)) {
      line += ` (faixa administrativa: ${formatBrl(min)} a ${formatBrl(max)})`;
    }
    return line;
  }
  return formatMonthlyAmount(amount, min, max);
}

function notificationChannel(company: Company): string {
  const email = company.email?.trim();
  if (email) {
    return `${email} e Painel Movly Empresas (notificações financeiras e operacionais)`;
  }
  return 'E-mail financeiro cadastrado no portal e Painel Movly Empresas';
}

export function buildCorporateCommercialSummaryVariables(
  company: Company,
  source?: CorporateCommercialSummarySource | null,
): CorporateCommercialSummaryVariables {
  const planProduct = source?.planProduct?.trim() || DEFAULT_PLAN_PRODUCT;
  const beneficiaryCount = source?.beneficiaryCount;
  const amount = source?.amountPerBeneficiary;
  const min = source?.subsidyMin;
  const max = source?.subsidyMax;

  return {
    summaryPlanProduct: planProduct,
    summaryBeneficiaryCount: formatBeneficiaryCount(beneficiaryCount ?? null),
    summaryMonthlyAmountPerBeneficiary: formatMonthlyAmount(amount, min, max),
    summaryCompanySubsidy: formatCompanySubsidy(amount, min, max),
    summaryBeneficiaryCopay:
      'Valores e franquias adicionais ao repasse corporativo, quando houver, conforme política publicada no portal e condições do estabelecimento',
    summaryBillingCycle: 'Pós-pago mensal (fatura consolidada por colaboradores elegíveis no ciclo)',
    summaryDueDay: '10 (dez) de cada mês civil, salvo divergência no Quadro-Resumo assinado ou na fatura',
    summaryDepositGuarantee:
      'Conforme análise de crédito, proposta comercial ou ciclo(s) médio(s) de faturamento indicados pela CONTRATADA',
    summaryFinancialExposureLimit:
      'Conforme proposta comercial, análise de crédito e limites operacionais informados pela CONTRATADA',
    summaryCurePeriod: '5 (cinco) dias úteis contados da notificação formal',
    summaryBeneficiarySuspension: 'A partir de 10 (dez) dias corridos de inadimplência, salvo cura no prazo',
    summaryTerminationForDefault:
      'A partir de 15 (quinze) dias corridos após notificação de inadimplemento não sanado',
    summaryNotificationChannel: notificationChannel(company),
    summaryContractDuration:
      '12 (doze) meses, com renovação automática por iguais períodos, salvo denúncia nos termos contratuais',
    summaryEarlyTerminationFee:
      '20% (vinte por cento) sobre o valor total das mensalidades vincendas até o encerramento do período mínimo contratado',
    summaryAcafRole:
      'Parceira institucional, sem responsabilidade solidária ou subsidiária pelas obrigações financeiras, operacionais, tributárias, trabalhistas ou indenizatórias da CONTRATANTE',
  };
}
