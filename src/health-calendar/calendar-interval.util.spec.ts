import { intervalsOverlap, parseIsoToMs } from './calendar-interval.util';

describe('calendar-interval.util', () => {
  it('detects overlap', () => {
    const a = { startMs: 0, endMs: 60 };
    const b = { startMs: 30, endMs: 90 };
    expect(intervalsOverlap(a, b)).toBe(true);
  });

  it('rejects touching edges', () => {
    const a = { startMs: 0, endMs: 60 };
    const b = { startMs: 60, endMs: 120 };
    expect(intervalsOverlap(a, b)).toBe(false);
  });

  it('parses ISO with offset', () => {
    const ms = parseIsoToMs('2026-01-15T10:00:00.000-03:00');
    expect(Number.isFinite(ms)).toBe(true);
  });
});