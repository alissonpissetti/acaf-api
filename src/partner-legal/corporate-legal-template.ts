import type { Company } from '../corporate/company.entity';
import {
  type CorporateCommercialSummarySource,
  buildCorporateCommercialSummaryVariables,
} from './corporate-commercial-summary';
import { formatCnpj, formatCpf, normalizeCpf } from '../users/person.utils';
import type { PartnerLegalDocument } from './partner-legal-document.entity';
import { renderPartnerLegalTemplate } from './partner-legal-template';
import {
  ACAF_INSTITUTIONAL_CNPJ,
  ACAF_INSTITUTIONAL_NAME,
  ALM_CONTRACTOR_ADDRESS,
  ALM_CONTRACTOR_CNPJ,
  ALM_CONTRACTOR_LEGAL_NAME,
  type CorporateLegalTemplateVariables,
} from './corporate-legal-template.variables';

export type BuildCorporateLegalContextInput = {
  company: Company;
  managerUser?: { name: string; email: string; cpf: string | null } | null;
  document?: PartnerLegalDocument | null;
  signature?: {
    signedName?: string;
    signedDocument?: string;
    signedAt?: Date;
  };
  commercial?: CorporateCommercialSummarySource | null;
};

export function buildCorporateOnboardingLegalContext(
  input: BuildCorporateLegalContextInput,
): CorporateLegalTemplateVariables {
  const company = input.company;
  const cnpjDigits = company.cnpj?.replace(/\D/g, '') ?? '';
  const user = input.managerUser;
  const managerCpf =
    user?.cpf && normalizeCpf(user.cpf).length >= 11 ? formatCpf(normalizeCpf(user.cpf)) : '—';

  const signedAt = input.signature?.signedAt;
  const signedAtLabel = signedAt
    ? signedAt.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
    : '—';

  const signedDocDigits = input.signature?.signedDocument
    ? normalizeCpf(input.signature.signedDocument)
    : '';
  const signedDocument =
    signedDocDigits.length >= 11
      ? formatCpf(signedDocDigits)
      : input.signature?.signedDocument?.trim() || '—';

  const effectiveSource = input.document?.effectiveAt ?? input.document?.publishedAt;
  const effectiveAt = effectiveSource
    ? effectiveSource.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
    : '—';

  const now = new Date();
  const contractMonth = now.toLocaleDateString('pt-BR', { month: 'long' });
  const contractYear = String(now.getFullYear());

  const managerName = user?.name?.trim() || '—';
  const signatoryQualification =
    managerName !== '—' && managerCpf !== '—'
      ? `${managerName}, gestor de RH, CPF ${managerCpf}`
      : '—';

  const summary = buildCorporateCommercialSummaryVariables(company, input.commercial);

  return {
    almLegalName: ALM_CONTRACTOR_LEGAL_NAME,
    almCnpj: ALM_CONTRACTOR_CNPJ,
    almAddress: ALM_CONTRACTOR_ADDRESS,
    acafLegalName: ACAF_INSTITUTIONAL_NAME,
    acafCnpj: ACAF_INSTITUTIONAL_CNPJ,
    companyLegalName: company.legalName?.trim() || '—',
    companyTradeName: company.tradeName?.trim() || company.legalName?.trim() || '—',
    companyCnpj: cnpjDigits ? formatCnpj(cnpjDigits) : '—',
    companyAddressFull: '—',
    companyEmail: company.email?.trim() || '—',
    companyPhone: company.phone?.trim() || '—',
    signatoryQualification,
    managerName,
    managerEmail: user?.email?.trim() || '—',
    managerCpf,
    contractMonth,
    contractYear,
    contractCity: 'Curitiba',
    contractState: 'PR',
    documentTitle: input.document?.title?.trim() || '—',
    documentVersion: input.document?.version != null ? String(input.document.version) : '—',
    effectiveAt,
    signedName:
      input.signature?.signedName?.trim() ||
      (managerName !== '—' ? managerName : '—'),
    signedDocument:
      input.signature?.signedDocument != null && signedDocument !== '—'
        ? signedDocument
        : managerCpf !== '—'
          ? managerCpf
          : '—',
    signedAt: signedAtLabel !== '—' ? signedAtLabel : effectiveAt !== '—' ? effectiveAt : '—',
    ...summary,
  };
}

export function renderCorporateLegalTemplate(
  contentHtml: string,
  variables: Partial<CorporateLegalTemplateVariables>,
): string {
  return renderPartnerLegalTemplate(contentHtml, variables as Partial<Record<string, string>>);
}