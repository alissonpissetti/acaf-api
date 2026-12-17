import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickPublicDomain, PRIVATE_DOMAIN_FIELDS, PUBLIC_DOMAIN_FIELDS } from './public-domain';

describe('pickPublicDomain (GET /api/domain e /shared/connect_domain.json)', () => {
  const filled = {
    schemaVersion: 1,
    connectFeePercent: 20,
    dailyFeePercent: 20,
    evolutionApiBaseUrl: 'https://evolution.internal.example',
    evolutionApiKey: 'chave-de-teste-nao-real',
    evolutionApiKeySet: true,
    evolutionWebhookUrl: 'https://api.example/webhook',
    apiPublicBaseUrl: 'https://api.example',
    smtpPassword: 'x',
    asaasApiKey: 'x',
    nextcloudToken: 'x',
    futureSecret: 'x',
    corporateBenefitPerMonth: 44.9,
    feeModel: { gymPortalVisible: 'a' },
    connectPlans: [{ id: 'p1', name: 'Plano', pricePerMonth: 10, tierIndex: 0 }],
    modalityCatalog: ['Musculação'],
    checkInCodePatterns: { connectMemberPrefix: 'MV' },
    checkInGeo: { maxRadiusKm: 0.5, help: 'h' },
    checkInLimits: { maxPerPersonPerDay: 1 },
  };

  it('remove evolutionApiKey e demais campos internos mesmo quando preenchidos', () => {
    const out = pickPublicDomain(filled);
    for (const key of PRIVATE_DOMAIN_FIELDS) expect(out).not.toHaveProperty(key);
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain('chave-de-teste-nao-real');
    expect(serialized).not.toContain('evolution');
  });

  it('não devolve campos desconhecidos adicionados no futuro (allowlist)', () => {
    const out = pickPublicDomain(filled);
    expect(out).not.toHaveProperty('futureSecret');
    expect(out).not.toHaveProperty('smtpPassword');
    expect(out).not.toHaveProperty('asaasApiKey');
    expect(out).not.toHaveProperty('nextcloudToken');
    for (const key of Object.keys(out)) {
      expect(PUBLIC_DOMAIN_FIELDS as readonly string[]).toContain(key);
    }
  });

  it('mantém os campos públicos usados por app, portais e site', () => {
    const out = pickPublicDomain(filled);
    expect(out.schemaVersion).toBe(1);
    expect(out.connectFeePercent).toBe(20);
    expect(out.dailyFeePercent).toBe(20);
    expect(out.connectPlans).toEqual(filled.connectPlans);
    expect(out.modalityCatalog).toEqual(filled.modalityCatalog);
    expect(out.checkInGeo).toEqual(filled.checkInGeo);
    expect(out.checkInCodePatterns).toEqual(filled.checkInCodePatterns);
    expect(out.checkInLimits).toEqual(filled.checkInLimits);
    expect(out.corporateBenefitPerMonth).toBe(44.9);
  });

  it('a allowlist não contém nenhum campo privado', () => {
    for (const key of PRIVATE_DOMAIN_FIELDS) {
      expect(PUBLIC_DOMAIN_FIELDS as readonly string[]).not.toContain(key);
    }
  });

  it('o arquivo shared/connect_domain.json do repositório, filtrado, não expõe campos da Evolution', () => {
    const raw = JSON.parse(
      readFileSync(join(process.cwd(), 'shared', 'connect_domain.json'), 'utf-8'),
    ) as Record<string, unknown>;
    const out = pickPublicDomain(raw);
    for (const key of Object.keys(out)) {
      expect(key.toLowerCase()).not.toMatch(/evolution|secret|token|password|apikey/);
    }
    expect(out.connectPlans).toBeDefined();
  });

  it('PartnerService usa a allowlist nas duas rotas públicas', () => {
    const src = readFileSync(join(__dirname, 'partner.service.ts'), 'utf-8');
    expect(src).toContain('...pickPublicDomain(domain),');
    expect(src).toContain('JSON.stringify(pickPublicDomain(domain))');
    expect(src).not.toMatch(/return \{\s*\.\.\.domain,/);
  });
});
