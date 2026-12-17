/* DEV-5 · teste no Asaas SANDBOX: cobrança de teste no cartão de teste + estorno igual ao da consulta sem check-in. */
import 'reflect-metadata';
import * as fs from 'fs';
import { ConfigService } from '@nestjs/config';
import { AsaasClient } from '../../src/asaas/asaas.client';
import { NO_SHOW_REFUND_DESCRIPTION } from '../../src/health-calendar/health-attendance.service';
import { applyAsaasPaymentToReleases, computeWithdrawalBalance, upsertReleaseForSale } from '../../src/partner/payoutReleases';

function loadEnv(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

async function main() {
  const env = loadEnv(__dirname + '/../../.env');
  const url = env.ASAAS_API_URL || env.ASAAS_API_BASE_URL || '';
  if (!/sandbox/i.test(url)) throw new Error('Abortado: ASAAS_API_URL não é sandbox.');
  const asaas = new AsaasClient(new ConfigService(env));
  const tag = 'dev5-test-' + Date.now();
  const existing = process.argv[2];
  if (existing) {
    await asaas.refundPayment(existing, { description: NO_SHOW_REFUND_DESCRIPTION });
    let p = await asaas.getPayment(existing);
    for (let i = 0; i < 8 && String(p.status).toUpperCase() !== 'REFUNDED'; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      p = await asaas.getPayment(existing);
    }
    console.log('estorno', existing, '->', p.status);
    const store: any = { units: [{ id: 'u1' }], payoutsByUnit: { u1: { monthLabel: 'dez', dailyPassGross: 5, dailyPassNet: 3.75, connectRepasseTotal: 0, totalNet: 3.75, status: 'open', connectLines: [], recentDailySales: [] } }, payoutHistoryByUnit: {}, connectOneTimeCheckouts: {}, payoutReleases: [], withdrawalRequests: [] };
    const s = { id: 'sale-hc-x', date: '2026-12-16', studentName: 'TESTE DEV-5', gross: 5, feePercent: 25, net: 3.75, unitId: 'u1' };
    store.payoutsByUnit.u1.recentDailySales.push(s);
    const entry = upsertReleaseForSale(store, { sale: s as any, unitId: 'u1', kind: 'health_consultation', connectOneTimePaymentId: 'x', requireAttendance: true });
    entry.asaasPaymentId = existing;
    applyAsaasPaymentToReleases(store, p, new Date());
    const bal = computeWithdrawalBalance(store, ['u1']);
    console.log('release', entry.status, 'saldo', bal.available, 'reversedNet', bal.reversedNet, 'total mês', store.payoutsByUnit.u1.dailyPassGross);
    try { await asaas.refundPayment(existing, { description: NO_SHOW_REFUND_DESCRIPTION }); console.log('segundo estorno: aceito (!)'); }
    catch (e) { console.log('segundo estorno direto no Asaas: recusado ->', (e as Error).message.slice(0, 160)); }
    return;
  }
  const customer =
    (await asaas.findCustomerByExternalReference('dev5-test-customer')) ??
    (await asaas.createCustomer({
      name: 'TESTE DEV-5 Estorno Consulta',
      cpfCnpj: '24971563792',
      email: 'dev5-teste@example.com',
      phone: '41988123456',
      externalReference: 'dev5-test-customer',
    }));
  console.log('customer', customer.id);
  const pay = await asaas.createAndCaptureCreditCardPayment({
    customerId: customer.id,
    value: 5,
    description: 'TESTE DEV-5 consulta (sandbox) ' + tag,
    externalReference: tag,
    creditCard: { holderName: 'TESTE DEV5', number: '5162306219378829', expiryMonth: '05', expiryYear: '2030', ccv: '318' },
    creditCardHolderInfo: {
      name: 'TESTE DEV-5', email: 'dev5-teste@example.com', cpfCnpj: '24971563792',
      postalCode: '80240000', addressNumber: '100', phone: '41988123456',
    },
    remoteIp: '127.0.0.1',
  });
  console.log('payment', pay.id, pay.status, pay.value);

  // Venda de consulta exigindo check-in, compensada a partir do retorno do Asaas.
  const store: any = {
    units: [{ id: 'u1' }], payoutsByUnit: { u1: { monthLabel: 'dez', dailyPassGross: 5, dailyPassNet: 3.75, connectRepasseTotal: 0, totalNet: 3.75, status: 'open', connectLines: [], recentDailySales: [] } },
    payoutHistoryByUnit: {}, connectOneTimeCheckouts: {}, payoutReleases: [], withdrawalRequests: [],
  };
  const s = { id: 'sale-hc-' + tag, date: '2026-12-16', studentName: 'TESTE DEV-5', gross: 5, feePercent: 25, net: 3.75, unitId: 'u1' };
  store.payoutsByUnit.u1.recentDailySales.push(s);
  const entry = upsertReleaseForSale(store, { sale: s as any, unitId: 'u1', kind: 'health_consultation', connectOneTimePaymentId: tag, requireAttendance: true });
  entry.asaasPaymentId = pay.id;
  applyAsaasPaymentToReleases(store, await asaas.getPayment(pay.id), new Date());
  console.log('antes do estorno: release', entry.status, 'attendance', entry.attendance, 'saldo', computeWithdrawalBalance(store, ['u1']).available);

  await asaas.refundPayment(pay.id, { description: NO_SHOW_REFUND_DESCRIPTION });
  let after = await asaas.getPayment(pay.id);
  for (let i = 0; i < 6 && String(after.status).toUpperCase() !== 'REFUNDED'; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    after = await asaas.getPayment(pay.id);
  }
  console.log('depois do estorno: Asaas status', after.status);
  applyAsaasPaymentToReleases(store, after, new Date());
  const bal = computeWithdrawalBalance(store, ['u1']);
  console.log('release', entry.status, 'saldo', bal.available, 'reversedNet', bal.reversedNet);
  try {
    await asaas.refundPayment(pay.id, { description: NO_SHOW_REFUND_DESCRIPTION });
    console.log('segundo estorno direto no Asaas: aceito (!)');
  } catch (e) {
    console.log('segundo estorno direto no Asaas: recusado ->', (e as Error).message.slice(0, 160));
  }
}
main().catch((e) => { console.error('FALHA', e instanceof Error ? e.message : e); process.exit(1); });

