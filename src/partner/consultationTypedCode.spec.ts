import { consultationShortCodeOf, resolveTypedConsultationCode } from './consultationTypedCode';

const U = 'g_acaf_grp_studio_corpo_livre_agua_verde_bela_vista_kvu4';
const A = 'CONS-MXOTCS30-' + U.toUpperCase();
const B = 'CONS-MXOTHPD0-' + U.toUpperCase();
const issued = [
  { code: A, unitId: U },
  { code: B, unitId: U },
  { code: 'PASS-MXOTCS30-' + U.toUpperCase(), unitId: U },
];

describe('consultationTypedCode', () => {
  it('extrai o trecho do meio do código CONS-', () => {
    expect(consultationShortCodeOf(A)).toBe('MXOTCS30');
    expect(consultationShortCodeOf('CONS-XYZ-U1')).toBeNull();
    expect(consultationShortCodeOf('PASS-MXOTCS30-X')).toBeNull();
  });
  it('código completo continua igual', () => {
    expect(resolveTypedConsultationCode(A.toLowerCase(), issued)).toEqual({ kind: 'full', code: A });
  });
  it('código curto, com espaço, hífen, minúsculas ou prefixo CONS, resolve para o completo', () => {
    for (const t of ['MXOTCS30', 'mxotcs30', 'MXOT CS30', 'MXOT-CS30', 'CONS-MXOTCS30', 'CONS MXOT CS30']) {
      expect(resolveTypedConsultationCode(t, issued, U)).toEqual({ kind: 'short', code: A });
    }
  });
  it('código curto desconhecido ou de outra unidade não resolve', () => {
    expect(resolveTypedConsultationCode('ZZZZZZZZ', issued, U)).toEqual({ kind: 'unknown' });
    expect(resolveTypedConsultationCode('MXOTCS30', issued, 'outra')).toEqual({ kind: 'unknown' });
    expect(resolveTypedConsultationCode('', issued)).toEqual({ kind: 'unknown' });
  });
  it('código curto repetido é ambíguo', () => {
    const dup = [...issued, { code: 'CONS-MXOTCS30-OUTRA', unitId: 'outra' }];
    expect(resolveTypedConsultationCode('MXOTCS30', dup)).toEqual({ kind: 'ambiguous' });
    expect(resolveTypedConsultationCode('MXOTCS30', dup, U)).toEqual({ kind: 'short', code: A });
  });
});
