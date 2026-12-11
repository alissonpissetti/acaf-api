export type ModalityCatalog = 'wellness' | 'health';

export function parseModalityCatalog(value?: string | null): ModalityCatalog {
  return value === 'health' ? 'health' : 'wellness';
}

export function modalityCatalogFromMovlyVertical(
  vertical?: 'fitness' | 'health' | null,
): ModalityCatalog {
  return vertical === 'health' ? 'health' : 'wellness';
}