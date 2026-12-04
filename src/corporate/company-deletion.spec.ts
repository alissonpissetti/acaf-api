import { buildCompanyDeletionMeta } from './company-deletion';

describe('buildCompanyDeletionMeta', () => {
  it('permite excluir sem vínculos financeiros', () => {
    expect(
      buildCompanyDeletionMeta({
        paidInvoiceTotal: 0,
        receivableCount: 0,
        payableCount: 0,
      }),
    ).toEqual({
      canDelete: true,
      deleteBlockedReason: null,
      paidCorporateInvoiceTotal: 0,
      financeReceivableCount: 0,
      financePayableCount: 0,
    });
  });

  it('bloqueia quando há total pago em faturas', () => {
    const result = buildCompanyDeletionMeta({
      paidInvoiceTotal: 150.5,
      receivableCount: 0,
      payableCount: 0,
    });
    expect(result.canDelete).toBe(false);
    expect(result.deleteBlockedReason).toContain('faturas corporativas');
    expect(result.deleteBlockedReason).toContain('150,50');
  });

  it('bloqueia quando há contas a receber ou a pagar', () => {
    const recv = buildCompanyDeletionMeta({
      paidInvoiceTotal: 0,
      receivableCount: 2,
      payableCount: 0,
    });
    expect(recv.canDelete).toBe(false);
    expect(recv.deleteBlockedReason).toContain('contas a receber');

    const pay = buildCompanyDeletionMeta({
      paidInvoiceTotal: 0,
      receivableCount: 0,
      payableCount: 1,
    });
    expect(pay.canDelete).toBe(false);
    expect(pay.deleteBlockedReason).toContain('conta a pagar');
  });
});