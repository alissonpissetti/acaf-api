import type { AcafMemberApiContact } from './types';
import type { NetworkPartnerContactEntry } from './types';
import { isValidMobilePhone } from '../users/person.utils';

function newContactId(): string {
  return `npc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

/** Telefone BR: celular 11 dígitos ou fixo 10. */
export function normalizeNetworkContactPhone(raw: string | null | undefined): string | undefined {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 11 && isValidMobilePhone(digits)) return digits;
  if (digits.length === 10) return digits;
  if (digits.length > 11) {
    const tail11 = digits.slice(-11);
    if (isValidMobilePhone(tail11)) return tail11;
    const tail10 = digits.slice(-10);
    if (tail10.length === 10) return tail10;
  }
  return undefined;
}

export function normalizeNetworkPartnerContacts(
  raw: unknown,
): NetworkPartnerContactEntry[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('partnerContacts deve ser uma lista.');
  }
  const out: NetworkPartnerContactEntry[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const row = item as Record<string, unknown>;
    const phone = normalizeNetworkContactPhone(String(row.phone ?? ''));
    if (!phone) continue;
    const name = String(row.name ?? '').trim();
    const role = String(row.role ?? '').trim();
    const id = String(row.id ?? '').trim() || newContactId();
    const source = row.source === 'api' ? 'api' : 'manual';
    out.push({
      id,
      name,
      role,
      phone,
      phoneDisplay: String(row.phoneDisplay ?? '').trim() || undefined,
      visibleOnSite: row.visibleOnSite === true,
      source,
    });
  }
  return out;
}

/** Mescla contatos da API sem sobrescrever linhas editadas manualmente no admin. */
export function mergeApiContactsIntoNetwork(
  existing: NetworkPartnerContactEntry[] | undefined,
  apiContacts: AcafMemberApiContact[],
): NetworkPartnerContactEntry[] {
  const byPhone = new Map<string, NetworkPartnerContactEntry>();
  for (const row of existing ?? []) {
    byPhone.set(row.phone, row);
  }
  for (const api of apiContacts) {
    const phone = normalizeNetworkContactPhone(api.phone);
    if (!phone) continue;
    const prev = byPhone.get(phone);
    if (!prev) {
      byPhone.set(phone, {
        id: newContactId(),
        name: api.name,
        role: api.role,
        phone,
        phoneDisplay: api.phoneDisplay,
        visibleOnSite: api.visibleOnSite,
        source: 'api',
      });
      continue;
    }
    if (prev.source === 'manual') continue;
    byPhone.set(phone, {
      ...prev,
      name: api.name || prev.name,
      role: api.role || prev.role,
      phoneDisplay: api.phoneDisplay || prev.phoneDisplay,
      visibleOnSite: api.visibleOnSite ?? prev.visibleOnSite,
      source: 'api',
    });
  }
  return [...byPhone.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}