import type { ApiStore, GymUnit } from './types';

export function unitIdForAcafCnpj(cnpj: string): string {
  return `g_acaf_${cnpj}`;
}

/** Resolve unidade por CNPJ (metadado ou id canônico `g_acaf_{cnpj}`). */
export function findUnitForAcafCnpj(store: ApiStore, cnpj: string): GymUnit | undefined {
  const byMeta = store.units.find((unit) => unit.acafAssociate?.cnpj === cnpj);
  if (byMeta) return byMeta;
  const canonicalId = unitIdForAcafCnpj(cnpj);
  return store.units.find((unit) => unit.id === canonicalId);
}