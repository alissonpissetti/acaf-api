/**
 * Allowlist do conteúdo público de shared/connect_domain.json.
 *
 * GET /api/domain e GET /shared/connect_domain.json são públicos (sem autenticação).
 * Antes eles devolviam o arquivo inteiro (...domain), o que incluía campos internos da
 * integração WhatsApp (evolutionApiBaseUrl, evolutionApiKey) e devolveria qualquer campo
 * novo adicionado ao arquivo no futuro — inclusive segredos.
 *
 * Agora só os campos listados aqui saem nas respostas públicas. Configurações sensíveis da
 * plataforma ficam apenas no endpoint autenticado do admin (GET /api/admin/connect-domain).
 * Ao adicionar um campo novo que os portais/app/site precisem publicamente, inclua-o aqui
 * de forma explícita (e nunca inclua chaves, tokens, senhas ou URLs internas).
 */
export const PUBLIC_DOMAIN_FIELDS = [
  'schemaVersion',
  'connectFeePercent',
  'dailyFeePercent',
  'healthFeePercent',
  'corporateBenefitPerMonth',
  'corporateBenefitMin',
  'corporateBenefitMax',
  'feeModel',
  'connectPlans',
  'modalityCatalog',
  'healthSpecialtyCatalog',
  'checkInCodePatterns',
  'checkInGeo',
  'checkInLimits',
  'checkInMaxRadiusKm',
  'gymSwitchMinCheckinsAtUnit',
] as const;

/** Campos internos/sensíveis que nunca devem aparecer em respostas públicas. */
export const PRIVATE_DOMAIN_FIELDS = [
  'evolutionApiBaseUrl',
  'evolutionApiKey',
  'evolutionApiKeySet',
  'evolutionWebhookUrl',
  'apiPublicBaseUrl',
] as const;

/** Retorna uma cópia do domínio contendo apenas os campos públicos permitidos. */
export function pickPublicDomain(domain: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PUBLIC_DOMAIN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(domain, key) && domain[key] !== undefined) {
      out[key] = domain[key];
    }
  }
  return out;
}
