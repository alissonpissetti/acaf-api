import type { IssuedCheckInCode } from './types';

/**
 * Código curto para digitar no atendimento.
 *
 * O QR da consulta carrega o código emitido pelo app:
 *   CONS-<instante em base36>-<ID DA UNIDADE>
 * (ex.: CONS-MXOTCS30-G_ACAF_GRP_..._KVU4, ~70 caracteres, inviável de ditar).
 * A parte que identifica a emissão é o trecho do meio (<instante em base36>).
 * O app mostra esse trecho abaixo do QR; aqui ele é aceito de volta e resolvido
 * para o código CONS-… completo, que segue as mesmas regras de sempre.
 */

export type TypedConsultationCodeResolution =
  | { kind: 'full'; code: string }
  | { kind: 'short'; code: string }
  | { kind: 'ambiguous' }
  | { kind: 'unknown' };

/** Trecho do meio de um código CONS-…, ou null se o formato não for esse. */
export function consultationShortCodeOf(issuedCode: string): string | null {
  const parts = issuedCode.trim().toUpperCase().split('-');
  if (parts.length < 3 || parts[0] !== 'CONS') return null;
  const token = parts[1] ?? '';
  return /^[0-9A-Z]{4,}$/.test(token) ? token : null;
}

/**
 * Resolve o que foi lido/digitado para o código emitido.
 * - Código completo (QR ou digitado) → devolvido como está.
 * - Código curto (com ou sem espaços/hífen, com ou sem "CONS" na frente) → código completo,
 *   desde que corresponda a exatamente um código CONS-… emitido (na unidade, quando informada).
 */
export function resolveTypedConsultationCode(
  raw: string,
  issuedCodes: Pick<IssuedCheckInCode, 'code' | 'unitId'>[],
  unitId?: string,
): TypedConsultationCodeResolution {
  const upper = (raw ?? '').trim().toUpperCase();
  if (!upper) return { kind: 'unknown' };
  if (issuedCodes.some((c) => c.code.toUpperCase() === upper)) return { kind: 'full', code: upper };

  const compact = upper.replace(/[\s\-–—.]+/g, '');
  if (issuedCodes.some((c) => c.code.toUpperCase().replace(/[\s\-]+/g, '') === compact)) {
    const hit = issuedCodes.find((c) => c.code.toUpperCase().replace(/[\s\-]+/g, '') === compact)!;
    return { kind: 'full', code: hit.code.toUpperCase() };
  }
  let token = compact;
  if (token.startsWith('CONS')) token = token.slice(4);
  if (!/^[0-9A-Z]{4,16}$/.test(token)) return { kind: 'unknown' };

  const matches = issuedCodes.filter(
    (c) =>
      c.code.toUpperCase().startsWith('CONS-') &&
      consultationShortCodeOf(c.code) === token &&
      (!unitId || c.unitId === unitId),
  );
  const distinct = [...new Set(matches.map((c) => c.code.toUpperCase()))];
  if (distinct.length === 1) return { kind: 'short', code: distinct[0]! };
  if (distinct.length > 1) return { kind: 'ambiguous' };
  return { kind: 'unknown' };
}
