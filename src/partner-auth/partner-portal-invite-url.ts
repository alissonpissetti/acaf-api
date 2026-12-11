import type { ConfigService } from '@nestjs/config';
import type { AdminNetwork } from '../partner/types';
import { networkMovlyVertical } from '../partner/movly-vertical';

const FITNESS_PORTAL_PRODUCTION = 'https://parceiro.sejamovly.com';
const HEALTH_PORTAL_PRODUCTION = 'https://parceiro-saude.sejamovly.com';

import type { PartnerInviteKind } from './partner-invite-kind';

export function partnerPortalBaseUrl(
  config: ConfigService,
  network?: AdminNetwork | null,
): string {
  const isHealth = networkMovlyVertical(network ?? undefined) === 'health';
  if (isHealth) {
    const fromEnv = config.get<string>('PARTNER_HEALTH_PORTAL_PUBLIC_URL')?.trim();
    if (fromEnv) return fromEnv.replace(/\/$/, '');
    return HEALTH_PORTAL_PRODUCTION;
  }
  const fromEnv = config.get<string>('PARTNER_PORTAL_PUBLIC_URL')?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  return FITNESS_PORTAL_PRODUCTION;
}

export function partnerInvitePath(kind: PartnerInviteKind, network?: AdminNetwork | null): string {
  const isHealth = networkMovlyVertical(network ?? undefined) === 'health';
  if (kind === 'team') {
    return isHealth ? 'login/equipe' : 'login/equipe';
  }
  return isHealth ? 'onboarding' : 'login/onboarding';
}

export function buildPartnerInviteUrl(
  config: ConfigService,
  token: string,
  kind: PartnerInviteKind,
  network?: AdminNetwork | null,
): string {
  const base = partnerPortalBaseUrl(config, network);
  const path = partnerInvitePath(kind, network);
  return `${base}/${path}/${encodeURIComponent(token.trim())}`;
}