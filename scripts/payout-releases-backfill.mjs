#!/usr/bin/env node
/**
 * Backfill / limpeza do saldo de saque (compensação Asaas).
 *
 * PADRÃO: somente leitura (dry-run). Nada é gravado sem flag explícita.
 *
 *   node scripts/payout-releases-backfill.mjs                 # relatório (não grava)
 *   node scripts/payout-releases-backfill.mjs --apply-releases  # cria payoutReleases para vendas antigas (não apaga nada)
 *   node scripts/payout-releases-backfill.mjs --purge-unlinked --confirm
 *       # APAGA do extrato (mês em aberto) as vendas sem cobrança Asaas vinculada e desconta os totais
 *       # (dailyPassGross/dailyPassNet/totalNet) do mês. Não mexe em check-ins, códigos, alunos nem agenda.
 *
 * IMPORTANTE: pare a API e o processo de jobs antes de usar --apply-releases / --purge-unlinked.
 * O store fica em memória na API e seria regravado por cima. Um backup JSON é salvo em
 * storage/backups/ antes de qualquer gravação.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';

const args = new Set(process.argv.slice(2));
const APPLY_RELEASES = args.has('--apply-releases');
const PURGE = args.has('--purge-unlinked');
const CONFIRM = args.has('--confirm');
if (PURGE && !CONFIRM) {
  console.error('--purge-unlinked exige --confirm.');
  process.exit(1);
}

const round2 = (n) => Math.round(n * 100) / 100;

function paymentIdForSale(sale) {
  if (sale.connectOneTimePaymentId) return sale.connectOneTimePaymentId;
  if (sale.id.startsWith('sale-dp-')) return sale.id.slice('sale-dp-'.length);
  if (sale.id.startsWith('sale-hc-')) {
    const id = sale.id.slice('sale-hc-'.length);
    return id.startsWith('appt-') ? null : id;
  }
  return null;
}

async function main() {
  const conn = await mysql.createConnection({
    uri: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });
  const [rows] = await conn.query("SELECT data FROM acaf_partner_store WHERE id = 'main'");
  if (!rows.length) throw new Error('acaf_partner_store main não encontrado');
  const store = typeof rows[0].data === 'string' ? JSON.parse(rows[0].data) : rows[0].data;
  const original = JSON.stringify(store);

  store.payoutReleases = Array.isArray(store.payoutReleases) ? store.payoutReleases : [];
  const releaseIds = new Set(store.payoutReleases.map((r) => r.id));
  const checkouts = store.connectOneTimeCheckouts ?? {};
  const unitName = (id) => store.units.find((u) => u.id === id)?.unitName ?? id;

  const report = [];
  const unlinked = [];
  const nowIso = new Date().toISOString();

  for (const [unitId, payout] of Object.entries(store.payoutsByUnit ?? {})) {
    for (const sale of payout.recentDailySales ?? []) {
      const paymentId = paymentIdForSale(sale);
      const checkout = paymentId ? checkouts[paymentId] : undefined;
      const linked = Boolean(paymentId);
      report.push({
        unidade: unitName(unitId),
        venda: sale.id,
        data: sale.date,
        bruto: sale.gross,
        liquido: sale.net,
        vinculo: linked ? 'checkout ' + paymentId + (checkout?.asaasPaymentId ? ' / asaas ' + checkout.asaasPaymentId : '') : 'sem cobrança Asaas',
        jaTemRelease: releaseIds.has(sale.id),
        mesStatus: payout.status,
      });
      if (!linked) unlinked.push({ unitId, sale });
      if (APPLY_RELEASES && !releaseIds.has(sale.id)) {
        store.payoutReleases.push({
          id: sale.id,
          unitId: sale.unitId || unitId,
          kind: sale.id.startsWith('sale-hc-') ? 'health_consultation' : 'daily_pass',
          saleDate: sale.date,
          holderName: sale.studentName,
          gross: sale.gross,
          feePercent: sale.feePercent,
          net: sale.net,
          connectOneTimePaymentId: paymentId ?? undefined,
          asaasPaymentId: checkout?.asaasPaymentId,
          status: linked ? 'pending_payment' : 'unlinked',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        sale.settlementStatus = linked ? 'pending_payment' : 'unlinked';
        releaseIds.add(sale.id);
      }
    }
  }

  console.log('Vendas no mês em aberto:', report.length);
  console.table(report);
  const unlinkedGross = round2(unlinked.reduce((a, x) => a + x.sale.gross, 0));
  console.log('Sem cobrança Asaas vinculada (nunca liberam saque):', unlinked.length, 'venda(s), bruto R$', unlinkedGross);
  const histSales = Object.values(store.payoutHistoryByUnit ?? {}).flat().reduce((a, m) => a + (m.recentDailySales?.length ?? 0), 0);
  console.log('Cópias no histórico (payoutHistoryByUnit, mês em aberto):', histSales);

  if (PURGE) {
    const removeIds = new Set(unlinked.map((x) => x.sale.id));
    for (const { unitId, sale } of unlinked) {
      const p = store.payoutsByUnit[unitId];
      if (p.status === 'paid') continue;
      p.recentDailySales = p.recentDailySales.filter((s) => s.id !== sale.id);
      p.dailyPassGross = Math.max(0, round2(p.dailyPassGross - sale.gross));
      p.dailyPassNet = Math.max(0, round2(p.dailyPassNet - sale.net));
      p.totalNet = round2(p.dailyPassNet + (p.connectRepasseTotal ?? 0));
      const h = store.payoutHistoryByUnit?.[unitId];
      if (h?.length && h[h.length - 1].status !== 'paid') h[h.length - 1] = { ...p };
    }
    store.payoutReleases = store.payoutReleases.filter((r) => !removeIds.has(r.id));
    console.log('PURGE: removidas', removeIds.size, 'venda(s) sem vínculo do mês em aberto.');
  }

  if (!APPLY_RELEASES && !PURGE) {
    console.log('\nDry-run: nada foi gravado.');
    await conn.end();
    return;
  }
  if (JSON.stringify(store) === original) {
    console.log('Nada a gravar.');
    await conn.end();
    return;
  }
  const dir = path.resolve('storage/backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'partner-store-main-' + nowIso.replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(file, original);
  console.log('Backup salvo em', file);
  await conn.query("UPDATE acaf_partner_store SET data = ? WHERE id = 'main'", [JSON.stringify(store)]);
  console.log('Store gravado.');
  await conn.end();
}

main().catch((e) => {
  console.error('ERRO:', e.message);
  process.exit(1);
});
