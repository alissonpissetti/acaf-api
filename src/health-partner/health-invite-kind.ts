export const HEALTH_INVITE_CLINIC_MANAGER = 'health_clinic_manager';
export const HEALTH_INVITE_CLINIC_SECRETARY = 'health_clinic_secretary';
export const HEALTH_INVITE_CLINIC_PROFESSIONAL = 'health_clinic_professional';
export const HEALTH_INVITE_PROFESSIONAL_SOLO = 'health_professional_solo';

export type HealthPartnerInviteKind =
  | typeof HEALTH_INVITE_CLINIC_MANAGER
  | typeof HEALTH_INVITE_CLINIC_SECRETARY
  | typeof HEALTH_INVITE_CLINIC_PROFESSIONAL
  | typeof HEALTH_INVITE_PROFESSIONAL_SOLO;

export function isHealthPartnerInviteKind(kind: string): boolean {
  return (
    kind === HEALTH_INVITE_CLINIC_MANAGER ||
    kind === HEALTH_INVITE_CLINIC_SECRETARY ||
    kind === HEALTH_INVITE_CLINIC_PROFESSIONAL ||
    kind === HEALTH_INVITE_PROFESSIONAL_SOLO
  );
}
