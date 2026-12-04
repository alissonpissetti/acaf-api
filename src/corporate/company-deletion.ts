export type CompanyDeletionCheckInput = {
  paidInvoiceTotal: number;
  receivableCount: number;
  payableCount: number;
};

/**
 * Regra de exclusão no admin.
 * Bloqueia com: faturas corporativas pagas (> R$ 0), contas a receber ou contas a pagar vinculadas.
 */
export function buildCompanyDeletionMeta(input: CompanyDeletionCheckInput): {
  canDelete: boolean;
  deleteBlockedReason: string | null;
  paidCorporateInvoiceTotal: number;
  financeReceivableCount: number;
  financePayableCount: number;
} {
  const paidTotal = Math.round(Number(input.paidInvoiceTotal) * 100) / 100;
  const receivableCount = Math.max(0, Math.floor(Number(input.receivableCount) || 0));
  const payableCount = Math.max(0, Math.floor(Number(input.payableCount) || 0));

  const reasons: string[] = [];

  if (paidTotal > 0.004) {
    const brl = paidTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    reasons.push(`pagamentos de faturas corporativas registrados (${brl})`);
  }
  if (receivableCount > 0) {
    reasons.push(
      receivableCount === 1
        ? '1 conta a receber no financeiro'
        : `${receivableCount} contas a receber no financeiro`,
    );
  }
  if (payableCount > 0) {
    reasons.push(
      payableCount === 1
        ? '1 conta a pagar no financeiro'
        : `${payableCount} contas a pagar no financeiro`,
    );
  }

  if (!reasons.length) {
    return {
      canDelete: true,
      deleteBlockedReason: null,
      paidCorporateInvoiceTotal: 0,
      financeReceivableCount: 0,
      financePayableCount: 0,
    };
  }

  return {
    canDelete: false,
    deleteBlockedReason: `Não é possível excluir a empresa: ${reasons.join('; ')}.`,
    paidCorporateInvoiceTotal: paidTotal > 0.004 ? paidTotal : 0,
    financeReceivableCount: receivableCount,
    financePayableCount: payableCount,
  };
}