import { ConfigService } from '@nestjs/config';
import {
  buildPartnerInviteUrl,
  partnerInvitePath,
  partnerPortalBaseUrl,
} from './partner-portal-invite-url';

function configWith(values: Record<string, string>): ConfigService {
  return {
    get: (key: string) => values[key],
  } as ConfigService;
}

describe('partner-portal-invite-url', () => {
  const cfg = configWith({
    PARTNER_PORTAL_PUBLIC_URL: 'http://fitness.test',
    PARTNER_HEALTH_PORTAL_PUBLIC_URL: 'http://health.test',
  });

  it('base e path wellness', () => {
    const net = { id: 'n1', name: 'Gym', movlyVertical: 'fitness' as const };
    expect(partnerPortalBaseUrl(cfg, net)).toBe('http://fitness.test');
    expect(partnerInvitePath('onboarding', net)).toBe('login/onboarding');
    expect(buildPartnerInviteUrl(cfg, 'abc', 'onboarding', net)).toBe(
      'http://fitness.test/login/onboarding/abc',
    );
  });

  it('base e path saúde', () => {
    const net = { id: 'n2', name: 'Clinic', movlyVertical: 'health' as const };
    expect(partnerPortalBaseUrl(cfg, net)).toBe('http://health.test');
    expect(partnerInvitePath('onboarding', net)).toBe('onboarding');
    expect(buildPartnerInviteUrl(cfg, 'tok', 'onboarding', net)).toBe(
      'http://health.test/onboarding/tok',
    );
  });
});