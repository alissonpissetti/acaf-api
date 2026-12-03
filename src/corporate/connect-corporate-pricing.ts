import { resolveConnectPlanQuote } from '../partner/connect-plan-pricing';
import type { ConnectPlanId } from '../partner/types';
import { roundMoney } from '../partner/connect-plan-pricing';

export type CorporatePlanPriceQuote = {
  catalogPrice: number;
  subsidyAmount: number;
  employeeCharge: number;
  companyPortion: number;
};

export function buildCorporatePlanPriceQuote(
  catalogPrice: number,
  subsidyAmount: number,
): CorporatePlanPriceQuote {
  const catalog = roundMoney(catalogPrice);
  const rawSubsidy = Number.isFinite(subsidyAmount) ? subsidyAmount : 0;
  const subsidy = roundMoney(Math.min(Math.max(0, rawSubsidy), catalog));
  const employeeCharge = roundMoney(Math.max(0, catalog - subsidy));
  return {
    catalogPrice: catalog,
    subsidyAmount: subsidy,
    employeeCharge,
    companyPortion: subsidy,
  };
}

export function resolveCorporatePlanQuoteByCatalog(
  catalogPrice: number,
  subsidyAmount: number,
): CorporatePlanPriceQuote {
  return buildCorporatePlanPriceQuote(catalogPrice, subsidyAmount);
}

export function resolveCorporateConnectPlanQuote(
  planId: ConnectPlanId,
  subsidyAmount: number,
): CorporatePlanPriceQuote & { planId: ConnectPlanId; planName: string } {
  const plan = resolveConnectPlanQuote(planId);
  const quote = buildCorporatePlanPriceQuote(plan.monthlyAmount, subsidyAmount);
  return { ...quote, planId, planName: plan.name };
}