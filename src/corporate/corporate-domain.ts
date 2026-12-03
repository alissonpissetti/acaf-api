export const DEFAULT_CORPORATE_BENEFIT_PER_MONTH = 44.9;
export const DEFAULT_CORPORATE_BENEFIT_MIN = 0;
export const DEFAULT_CORPORATE_BENEFIT_MAX = 799.9;

export function getCorporateBenefitPerMonth(domain?: { corporateBenefitPerMonth?: number }): number {
  const value = domain?.corporateBenefitPerMonth ?? DEFAULT_CORPORATE_BENEFIT_PER_MONTH;
  return Math.round(value * 100) / 100;
}

export function getCorporateBenefitBounds(domain?: {
  corporateBenefitMin?: number;
  corporateBenefitMax?: number;
}): { min: number; max: number } {
  const min = domain?.corporateBenefitMin ?? DEFAULT_CORPORATE_BENEFIT_MIN;
  const max = domain?.corporateBenefitMax ?? DEFAULT_CORPORATE_BENEFIT_MAX;
  return {
    min: Math.round(min * 100) / 100,
    max: Math.round(max * 100) / 100,
  };
}

export function currentMonthKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}
