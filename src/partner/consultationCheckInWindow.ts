/**
 * Janela de check-in (leitura do QR) da consulta de saúde paga no app.
 *
 * Mesma regra que o app já usa para exibir o QR (acaf-app/lib/utils/health_consultation_policy.dart):
 * abre 1 h antes do início e fecha 1 h após o fim do horário agendado.
 * Depois que a janela fecha sem confirmação, o atendimento é tratado como não realizado
 * e o pagamento é estornado ao cliente.
 */
export const CONSULTATION_CHECK_IN_OPENS_BEFORE_MS = 60 * 60 * 1000;
export const CONSULTATION_CHECK_IN_CLOSES_AFTER_MS = 60 * 60 * 1000;

/** Brasil sem horário de verão desde 2019: America/Sao_Paulo = UTC-3. */
const BRAZIL_OFFSET = '-03:00';

export type ConsultationCheckInPhase = 'before' | 'open' | 'closed';

export type ConsultationCheckInWindow = { opensAt: Date; closesAt: Date };

export function consultationCheckInWindow(
  startAt: Date | string,
  endAt: Date | string,
): ConsultationCheckInWindow {
  const start = new Date(startAt).getTime();
  const endRaw = new Date(endAt).getTime();
  const end = Number.isFinite(endRaw) && endRaw > start ? endRaw : start;
  return {
    opensAt: new Date(start - CONSULTATION_CHECK_IN_OPENS_BEFORE_MS),
    closesAt: new Date(end + CONSULTATION_CHECK_IN_CLOSES_AFTER_MS),
  };
}

/** Janela inclusiva nas duas pontas (igual ao app). */
export function consultationCheckInPhase(
  startAt: Date | string,
  endAt: Date | string,
  now: Date = new Date(),
): ConsultationCheckInPhase {
  const w = consultationCheckInWindow(startAt, endAt);
  const t = now.getTime();
  if (t < w.opensAt.getTime()) return 'before';
  if (t > w.closesAt.getTime()) return 'closed';
  return 'open';
}

/** "2026-12-16" + "15:00" (horário de Brasília) → Date. */
export function brazilDateTime(dateKey: string, hm: string): Date | null {
  const d = dateKey?.trim();
  const raw = hm?.trim();
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d) || !raw) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(raw);
  if (!m) return null;
  const iso = d + 'T' + m[1].padStart(2, '0') + ':' + m[2] + ':00' + BRAZIL_OFFSET;
  const out = new Date(iso);
  return Number.isNaN(out.getTime()) ? null : out;
}

/** HH:MM em horário de Brasília. */
export function brazilHm(at: Date | string): string {
  const d = new Date(new Date(at).getTime() - 3 * 60 * 60 * 1000);
  return d.toISOString().slice(11, 16);
}

/** YYYY-MM-DD em horário de Brasília. */
export function brazilDateKey(at: Date | string): string {
  const d = new Date(new Date(at).getTime() - 3 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

export function formatConsultationCheckInWindow(w: ConsultationCheckInWindow): string {
  const sameDay = brazilDateKey(w.opensAt) === brazilDateKey(w.closesAt);
  const fmtDate = (d: Date) => brazilDateKey(d).split('-').reverse().join('/');
  return sameDay
    ? fmtDate(w.opensAt) + ', das ' + brazilHm(w.opensAt) + ' às ' + brazilHm(w.closesAt)
    : 'de ' + fmtDate(w.opensAt) + ' ' + brazilHm(w.opensAt) + ' até ' + fmtDate(w.closesAt) + ' ' + brazilHm(w.closesAt);
}

/** Mensagem de bloqueio quando a leitura do QR acontece fora da janela. */
export function consultationCheckInBlockedMessage(
  phase: Exclude<ConsultationCheckInPhase, 'open'>,
  w: ConsultationCheckInWindow,
): string {
  const range = formatConsultationCheckInWindow(w);
  return phase === 'before'
    ? 'Check-in da consulta ainda não liberado. O QR vale ' + range + ' (1 h antes até 1 h após o horário).'
    : 'Período de check-in da consulta encerrado (' + range + '). Atendimento não confirmado.';
}
