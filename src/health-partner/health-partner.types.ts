import type { ClinicProfessionalLink } from './clinic-professional-link.entity';
import type { HealthProfessional } from './health-professional.entity';

export type HealthPartnerSession = {
  professional: HealthProfessional | null;
  clinicManagerNetworkIds: string[];
  /** Clínicas em que o usuário é secretária/equipe administrativa (agenda e pacientes). */
  clinicStaffNetworkIds: string[];
  activeLinks: ClinicProfessionalLink[];
  roles: {
    isProfessional: boolean;
    isClinicManager: boolean;
    isClinicStaff: boolean;
    /** Só secretária: sem gestão da clínica, sem perfil profissional e sem unidades vinculadas diretamente. */
    isClinicStaffOnly: boolean;
  };
};

export type ResolvedHealthPartnerAccess = {
  unitIds: string[];
  health: HealthPartnerSession;
};

export function parseSpecialtiesJson(raw: string | null): string[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((x) => String(x).trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export function stringifySpecialties(specialties: string[]): string {
  return JSON.stringify([...new Set(specialties.map((s) => s.trim()).filter(Boolean))]);
}