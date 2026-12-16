export type TimeInterval = { startMs: number; endMs: number };

export function parseIsoToMs(iso: string | Date): number {
  return iso instanceof Date ? iso.getTime() : new Date(iso).getTime();
}

export function intervalsOverlap(a: TimeInterval, b: TimeInterval): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

export function mergeIntervals(intervals: TimeInterval[]): TimeInterval[] {
  if (!intervals.length) return [];
  const sorted = [...intervals].sort((x, y) => x.startMs - y.startMs);
  const out: TimeInterval[] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!;
    const last = out[out.length - 1]!;
    if (cur.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, cur.endMs);
    } else {
      out.push({ ...cur });
    }
  }
  return out;
}

/** YYYY-MM-DD em America/Sao_Paulo (aprox. via offset fixo -12:00 para MVP). */
export function dateKeyInBrazil(ms: number): string {
  const d = new Date(ms - 3 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

export function timeHmInBrazil(ms: number): string {
  const d = new Date(ms - 3 * 60 * 60 * 1000);
  const h = d.getUTCHours().toString().padStart(2, '0');
  const m = d.getUTCMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
}

/** Normaliza horário da grade para HH:mm (aceita HH:mm:ss). */
export function normalizeScheduleTimeHm(raw: string): string {
  const t = raw.trim();
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) return t;
  return `${m[1]!.padStart(2, '0')}:${m[2]!}`;
}

/** Converte data + HH:mm (grade saúde) para ISO UTC. */
export function brazilSlotToIso(date: string, time: string): string {
  const hm = normalizeScheduleTimeHm(time);
  return new Date(`${date}T${hm}:00-03:00`).toISOString();
}