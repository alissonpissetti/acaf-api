import { buildCorporatePlanPriceQuote } from './connect-corporate-pricing';

describe('connect-corporate-pricing', () => {
  it('splits catalog and subsidy into copay', () => {
    const quote = buildCorporatePlanPriceQuote(600, 200);
    expect(quote.catalogPrice).toBe(600);
    expect(quote.subsidyAmount).toBe(200);
    expect(quote.employeeCharge).toBe(400);
  });

  it('caps subsidy at catalog price', () => {
    const quote = buildCorporatePlanPriceQuote(44.9, 500);
    expect(quote.subsidyAmount).toBe(44.9);
    expect(quote.employeeCharge).toBe(0);
  });

  it('non-corporate is full catalog on employee', () => {
    const quote = buildCorporatePlanPriceQuote(129.9, 0);
    expect(quote.employeeCharge).toBe(129.9);
    expect(quote.subsidyAmount).toBe(0);
  });
});