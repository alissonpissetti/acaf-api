import type { ExternalCalendarBlock } from './external-calendar-block.entity';

/** Texto padrão dos eventos amarelos Movly publicados no Google (disponibilidade). */
export const MOVLY_GOOGLE_AVAILABILITY_MARKER =
  'Horário de atendimento na agenda Movly (disponível para agendamentos)';

/**
 * Blocos importados do Google/iCal que na verdade sinalizam horário livre na agenda Movly —
 * não devem reduzir disponibilidade no app nem no `hasConflict`.
 */
export function isMovlyPublishedAvailabilityBlock(block: {
  title?: string | null;
  description?: string | null;
}): boolean {
  const desc = block.description?.trim() ?? '';
  if (desc.includes(MOVLY_GOOGLE_AVAILABILITY_MARKER)) return true;
  const title = block.title?.trim() ?? '';
  if (/^Atendimento\s*·/i.test(title)) return true;
  return false;
}

export function modalityFromMovlyAvailabilityBlock(block: {
  title?: string | null;
  description?: string | null;
}): string {
  const title = block.title?.trim() ?? '';
  const fromTitle = title.replace(/^Atendimento\s*·\s*/i, '').trim();
  if (fromTitle) return fromTitle;
  return '';
}

/** Evento vindo do Google que é espelho da grade Movly (não bloqueio externo). */
export function isMovlyPublishedAvailabilityGoogleEvent(ev: {
  summary?: string | null;
  description?: string | null;
}): boolean {
  return isMovlyPublishedAvailabilityBlock({
    title: ev.summary,
    description: ev.description,
  });
}