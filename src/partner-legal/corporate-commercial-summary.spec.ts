import type { Company } from '../corporate/company.entity';
import { buildCorporateCommercialSummaryVariables } from './corporate-commercial-summary';

describe('buildCorporateCommercialSummaryVariables', () => {
  const company = {
    legalName: 'TESTE SA',
    tradeName: 'Teste',
    email: 'financeiro@teste.com.br',
    phone: null,
  } as Company;

  it('formats repasse and beneficiary count from policy data', () => {
    const vars = buildCorporateCommercialSummaryVariables(company, {
      beneficiaryCount: 25,
      amountPerBeneficiary: 44.9,
      subsidyMin: 10,
      subsidyMax: 300,
    });
    expect(vars.summaryBeneficiaryCount).toBe('25');
    expect(vars.summaryMonthlyAmountPerBeneficiary).toContain('R$');
    expect(vars.summaryCompanySubsidy).toContain('44,90');
    expect(vars.summaryNotificationChannel).toContain('financeiro@teste.com.br');
  });
});