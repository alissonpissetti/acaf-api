import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { In, Repository } from 'typeorm';
import { PartnerAuthService } from '../partner-auth/partner-auth.service';
import { PartnerOnboardingInvite } from '../partner-auth/partner-onboarding-invite.entity';
import { partnerPortalBaseUrl } from '../partner-auth/partner-portal-invite-url';
import { UnitCoordinatesService } from '../partner/unit-coordinates.service';
import { loadStore } from '../partner/store';
import { networkMovlyVertical } from '../partner/movly-vertical';
import { isRemotePhotoUrl, normalizeNextcloudPublicUrl } from '../partner/photoUrls';
import { PartnerAccessService } from '../platform-users/partner-access.service';
import { UserRole } from '../users/user.entity';
import { isValidCpf, normalizeCpf } from '../users/person.utils';
import { UsersService } from '../users/users.service';
import { ProfessionalCalendarConnection } from '../health-calendar/professional-calendar-connection.entity';
import {
  CLINIC_ACCESS_ROLE_MANAGER,
  CLINIC_ACCESS_ROLE_SECRETARY,
  ClinicManagerAccess,
  type ClinicAccessRole,
} from './clinic-manager-access.entity';
import { ClinicProfessionalLink } from './clinic-professional-link.entity';
import { HealthProfessional } from './health-professional.entity';
import {
  HEALTH_INVITE_CLINIC_MANAGER,
  HEALTH_INVITE_CLINIC_SECRETARY,
  HEALTH_INVITE_CLINIC_PROFESSIONAL,
  HEALTH_INVITE_PROFESSIONAL_SOLO,
  isHealthPartnerInviteKind,
} from './health-invite-kind';
import { HealthPartnerAccessService } from './health-partner-access.service';
import {
  parseSpecialtiesJson,
  stringifySpecialties,
  type HealthPartnerSession,
} from './health-partner.types';
import {
  addressHintFromClinicNetwork,
  createHealthNetworkInStore,
  createProfessionalUnitInStore,
  patchUnitInStore,
  readStore,
  syncProfessionalUnitNames,
} from './health-store.util';
import { updateStore } from '../partner/store';
import type { AdminNetwork } from '../partner/types';

const TOKEN_BYTES = 24;
const DEFAULT_TTL_DAYS = 14;

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function healthPortalBase(config: ConfigService, networkId?: string): string {
  const store = loadStore();
  const network = networkId ? store.networks.find((n) => n.id === networkId) : undefined;
  return partnerPortalBaseUrl(
    config,
    network ?? ({ movlyVertical: 'health' } as import('../partner/types').AdminNetwork),
  );
}

@Injectable()
export class HealthPartnerService {
  constructor(
    @InjectRepository(HealthProfessional)
    private readonly professionals: Repository<HealthProfessional>,
    @InjectRepository(ClinicProfessionalLink)
    private readonly links: Repository<ClinicProfessionalLink>,
    @InjectRepository(ClinicManagerAccess)
    private readonly clinicManagers: Repository<ClinicManagerAccess>,
    @InjectRepository(PartnerOnboardingInvite)
    private readonly invites: Repository<PartnerOnboardingInvite>,
    @InjectRepository(ProfessionalCalendarConnection)
    private readonly calendarConnections: Repository<ProfessionalCalendarConnection>,
    private readonly healthAccess: HealthPartnerAccessService,
    private readonly partnerAccess: PartnerAccessService,
    private readonly users: UsersService,
    @Inject(forwardRef(() => PartnerAuthService))
    private readonly partnerAuth: PartnerAuthService,
    private readonly unitCoordinates: UnitCoordinatesService,
    private readonly config: ConfigService,
  ) {}

  async sessionForUser(userId: string) {
    const resolved = await this.healthAccess.resolveAccess(userId);
    // Cura dados antigos: unidades do profissional (solo/vínculos) mantinham o nome de quando foram criadas.
    const proForSync = resolved.health.professional;
    if (proForSync?.displayName?.trim()) {
      syncProfessionalUnitNames(
        [
          ...(proForSync.soloUnitId ? [proForSync.soloUnitId] : []),
          ...resolved.health.activeLinks.map((l) => l.unitId),
        ],
        proForSync.displayName,
      );
    }
    const store = loadStore();
    const teamNetworkIds = [
      ...new Set([
        ...resolved.health.clinicManagerNetworkIds,
        ...resolved.health.clinicStaffNetworkIds,
      ]),
    ];
    const managedClinics = teamNetworkIds.map((networkId) => {
      const network = store.networks.find((n) => n.id === networkId);
      return {
        networkId,
        networkName: network?.name ?? networkId,
      };
    });
    return {
      ...resolved.health,
      unitIds: resolved.unitIds,
      managedClinics,
    };
  }

  private async createInviteRow(input: {
    kind: string;
    networkId: string;
    professionalId?: string | null;
    linkId?: string | null;
    createdByUserId?: string | null;
    ttlDays?: number;
  }) {
    const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + (input.ttlDays ?? DEFAULT_TTL_DAYS));
    const row = this.invites.create({
      tokenHash: sha256Hex(token),
      networkId: input.networkId,
      kind: input.kind,
      professionalId: input.professionalId ?? null,
      linkId: input.linkId ?? null,
      createdByUserId: input.createdByUserId ?? null,
      expiresAt,
      usedAt: null,
      usedByUserId: null,
    });
    await this.invites.save(row);
    const inviteUrl = `${healthPortalBase(this.config, input.networkId)}/onboarding/${encodeURIComponent(token)}`;
    return { token, expiresAt: expiresAt.toISOString(), inviteUrl, inviteKind: input.kind };
  }

  async adminCreateSoloProfessionalInvite(createdByUserId: string | null) {
    return this.createInviteRow({
      kind: HEALTH_INVITE_PROFESSIONAL_SOLO,
      networkId: '',
      createdByUserId,
    });
  }

  async adminCreateClinicManagerInvite(networkId: string, createdByUserId: string | null) {
    const trimmed = networkId.trim();
    const network = loadStore().networks.find((n) => n.id === trimmed);
    if (!network || networkMovlyVertical(network) !== 'health') {
      throw new BadRequestException('Rede saúde não encontrada.');
    }
    const invite = await this.createInviteRow({
      kind: HEALTH_INVITE_CLINIC_MANAGER,
      networkId: trimmed,
      createdByUserId,
    });
    // Persiste o último link na rede (rotação: o novo substitui o exibido no admin), para que a
    // tela de detalhe continue mostrando o link após recarregar — mesmo padrão do Wellness.
    updateStore((store) => {
      const target = store.networks.find((n) => n.id === trimmed);
      if (!target) return;
      target.healthClinicManagerInviteToken = invite.token;
      target.healthClinicManagerInviteExpiresAt = invite.expiresAt;
    });
    return invite;
  }

  /**
   * Link do convite de gestor da clínica salvo na rede (admin). Retorna null quando não há token
   * salvo (links antigos guardavam só o hash) ou quando a linha do convite não existe mais.
   */
  async describePersistedClinicManagerInvite(network: AdminNetwork): Promise<{
    inviteUrl: string;
    expiresAt: string;
    inviteKind: typeof HEALTH_INVITE_CLINIC_MANAGER;
    used: boolean;
    expired: boolean;
  } | null> {
    if (networkMovlyVertical(network) !== 'health') return null;
    const token =
      typeof network.healthClinicManagerInviteToken === 'string'
        ? network.healthClinicManagerInviteToken.trim()
        : '';
    if (!token) return null;
    const row = await this.invites.findOne({
      where: {
        tokenHash: sha256Hex(token),
        networkId: network.id,
        kind: HEALTH_INVITE_CLINIC_MANAGER,
      },
    });
    if (!row) return null;
    return {
      inviteUrl: `${healthPortalBase(this.config, network.id)}/onboarding/${encodeURIComponent(token)}`,
      expiresAt: row.expiresAt.toISOString(),
      inviteKind: HEALTH_INVITE_CLINIC_MANAGER,
      used: Boolean(row.usedAt),
      expired: new Date() > row.expiresAt,
    };
  }

  async assertClinicManager(userId: string, networkId: string) {
    const ok = await this.healthAccess.isClinicManagerForNetwork(userId, networkId);
    if (!ok) {
      throw new ForbiddenException('Apenas gestores da clínica podem executar esta ação.');
    }
  }

  /** Gestor ou secretária — consultas de leitura/operação de agenda da clínica. */
  async assertClinicTeam(userId: string, networkId: string) {
    const ok = await this.healthAccess.isClinicTeamForNetwork(userId, networkId.trim());
    if (!ok) {
      throw new ForbiddenException('Apenas a equipe da clínica pode executar esta ação.');
    }
  }

  async assertHealthClinicNetwork(networkId: string) {
    const trimmed = networkId.trim();
    const network = loadStore().networks.find((n) => n.id === trimmed);
    if (!network || networkMovlyVertical(network) !== 'health') {
      throw new BadRequestException('Rede saúde não encontrada.');
    }
    return network;
  }

  private async mapClinicProfessionalRows(rows: ClinicProfessionalLink[]) {
    const proIds = [...new Set(rows.map((r) => r.professionalId))];
    const pros = proIds.length
      ? await this.professionals.find({ where: { id: In(proIds) } })
      : [];
    const proMap = new Map(pros.map((p) => [p.id, p]));
    const store = readStore();
    return rows.map((link) => {
      const pro = proMap.get(link.professionalId);
      const unit = store.units.find((u) => u.id === link.unitId);
      const profileSpecs = parseSpecialtiesJson(pro?.specialtiesJson ?? null);
      const unitModalities = unit?.modalities ?? [];
      const specialties = [...new Set([...profileSpecs, ...unitModalities])];
      return {
        linkId: link.id,
        professionalId: link.professionalId,
        displayName: pro?.displayName ?? unit?.unitName ?? '—',
        status: link.status,
        visibleInApp: link.visibleInApp,
        dailyPassPrice:
          link.dailyPassPrice != null ? Number(link.dailyPassPrice) : unit?.dailyPassPrice,
        unitId: link.unitId,
        hasLogin: Boolean(pro?.userId),
        specialties,
      };
    });
  }

  async listClinicProfessionalsByNetwork(networkId: string) {
    await this.assertHealthClinicNetwork(networkId);
    const trimmed = networkId.trim();
    const rows = await this.links.find({
      where: { networkId: trimmed },
      order: { createdAt: 'ASC' },
    });
    return this.mapClinicProfessionalRows(rows);
  }

  private async adminListClinicAccess(networkId: string, role: ClinicAccessRole) {
    const network = await this.assertHealthClinicNetwork(networkId);
    const rows = await this.clinicManagers.find({
      where: { networkId: network.id, role },
      order: { createdAt: 'ASC' },
    });
    return Promise.all(
      rows.map(async (row) => {
        const user = await this.users.findById(row.userId);
        return {
          id: row.id,
          userId: row.userId,
          role: row.role,
          name: user?.name ?? null,
          email: user?.email ?? null,
          active: user ? Boolean(user.active) && !user.deletedAt : false,
          linkedAt: row.createdAt,
        };
      }),
    );
  }

  private async adminRemoveClinicAccess(networkId: string, userId: string, role: ClinicAccessRole) {
    const network = await this.assertHealthClinicNetwork(networkId);
    const row = await this.clinicManagers.findOne({
      where: { networkId: network.id, userId: userId.trim(), role },
    });
    if (!row) {
      throw new NotFoundException(
        role === CLINIC_ACCESS_ROLE_SECRETARY
          ? 'Secretária não está vinculada a esta clínica.'
          : 'Gestor não está vinculado a esta clínica.',
      );
    }
    await this.clinicManagers.delete({ id: row.id });
    return { ok: true };
  }

  /** Gestores vinculados à clínica (acaf_clinic_manager_access, role=manager) — detalhe do parceiro Saúde no admin. */
  async adminListClinicManagers(networkId: string) {
    return this.adminListClinicAccess(networkId, CLINIC_ACCESS_ROLE_MANAGER);
  }

  /**
   * Remove o vínculo de gestor (acaf_clinic_manager_access) entre usuário e clínica.
   * Não exclui o usuário da plataforma nem outros acessos (profissional, unidades).
   */
  async adminRemoveClinicManager(networkId: string, userId: string) {
    return this.adminRemoveClinicAccess(networkId, userId, CLINIC_ACCESS_ROLE_MANAGER);
  }

  /** Secretárias / equipe administrativa (acaf_clinic_manager_access, role=secretary). */
  async adminListClinicStaff(networkId: string) {
    return this.adminListClinicAccess(networkId, CLINIC_ACCESS_ROLE_SECRETARY);
  }

  async adminRemoveClinicStaff(networkId: string, userId: string) {
    return this.adminRemoveClinicAccess(networkId, userId, CLINIC_ACCESS_ROLE_SECRETARY);
  }

  /**
   * Adiciona secretária à clínica a partir do admin.
   * - E-mail de conta já existente e ativa: vincula na hora (sem convite).
   * - Caso contrário: gera convite (14 dias) para onboarding no portal movly.saúde.
   * Quem já é gestor da clínica não é rebaixado (retorna conflito).
   */
  async adminCreateClinicStaff(
    networkId: string,
    createdByUserId: string | null,
    body: { email?: string },
  ) {
    const network = await this.assertHealthClinicNetwork(networkId);
    const email = body.email?.trim().toLowerCase() ?? '';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('Informe um e-mail válido.');
    }

    if (email) {
      const user = await this.users.findByEmail(email);
      if (user && user.active && !user.deletedAt) {
        const existing = await this.clinicManagers.findOne({
          where: { networkId: network.id, userId: user.id },
        });
        if (existing?.role === CLINIC_ACCESS_ROLE_MANAGER) {
          throw new ConflictException('Esta pessoa já é gestora desta clínica.');
        }
        if (!existing) {
          await this.clinicManagers.save(
            this.clinicManagers.create({
              networkId: network.id,
              userId: user.id,
              role: CLINIC_ACCESS_ROLE_SECRETARY,
            }),
          );
        }
        return {
          linkMode: 'immediate' as const,
          alreadyLinked: Boolean(existing),
          inviteUrl: null,
          existingUserName: user.name,
          userId: user.id,
        };
      }
    }

    const invite = await this.createInviteRow({
      kind: HEALTH_INVITE_CLINIC_SECRETARY,
      networkId: network.id,
      createdByUserId,
    });
    return {
      linkMode: 'invite' as const,
      alreadyLinked: false as const,
      existingUserName: null,
      ...invite,
    };
  }

  async adminListClinicProfessionals(networkId: string) {
    return this.listClinicProfessionalsByNetwork(networkId);
  }

  async clinicCreateProfessionalInvite(
    managerUserId: string,
    networkId: string,
    body: {
      displayName: string;
      specialties?: string[];
      visibleInApp?: boolean;
      dailyPassPrice?: number;
      email?: string;
    },
  ) {
    await this.assertClinicManager(managerUserId, networkId);
    return this.createClinicProfessionalInviteForNetwork(networkId, body, managerUserId);
  }

  /** Gestor que também atende na clínica — vincula a própria conta sem convite por e-mail. */
  async clinicRegisterManagerAsProfessional(
    managerUserId: string,
    networkId: string,
    body: {
      displayName?: string;
      specialties?: string[];
      dailyPassPrice?: number;
      visibleInApp?: boolean;
    },
  ) {
    await this.assertClinicManager(managerUserId, networkId);
    const user = await this.users.findById(managerUserId);
    if (!user?.email) {
      throw new BadRequestException('Conta sem e-mail válido.');
    }
    const existingPro = await this.professionals.findOne({ where: { userId: managerUserId } });
    if (existingPro) {
      const link = await this.links.findOne({
        where: { networkId: networkId.trim(), professionalId: existingPro.id, status: 'active' },
      });
      if (link) {
        return { alreadyLinked: true as const, linkId: link.id, unitId: link.unitId };
      }
    }
    return this.createClinicProfessionalInviteForNetwork(
      networkId,
      {
        displayName: body.displayName?.trim() || user.name,
        email: user.email,
        specialties: body.specialties ?? [],
        dailyPassPrice: body.dailyPassPrice,
        visibleInApp: body.visibleInApp !== false,
      },
      managerUserId,
    );
  }

  async adminCreateClinicProfessional(
    networkId: string,
    body: {
      displayName: string;
      specialties?: string[];
      visibleInApp?: boolean;
      dailyPassPrice?: number;
      email?: string;
    },
    createdByUserId: string | null,
  ) {
    await this.assertHealthClinicNetwork(networkId);
    return this.createClinicProfessionalInviteForNetwork(networkId, body, createdByUserId);
  }

  private async createClinicProfessionalInviteForNetwork(
    networkId: string,
    body: {
      displayName: string;
      specialties?: string[];
      visibleInApp?: boolean;
      dailyPassPrice?: number;
      email?: string;
    },
    createdByUserId: string | null,
  ) {
    const displayName = body.displayName?.trim();
    if (!displayName) {
      throw new BadRequestException('Informe o nome do profissional.');
    }

    const specialties = body.specialties ?? [];
    const address = addressHintFromClinicNetwork(networkId);
    const unitId = await createProfessionalUnitInStore({
      networkId,
      displayName,
      specialties,
      address,
      dailyPassPrice: body.dailyPassPrice,
      applyCoordinates: (u) => this.unitCoordinates.applyToUnit(u),
    });

    let professional: HealthProfessional | null = null;
    const email = body.email?.trim().toLowerCase();
    let existingUser: Awaited<ReturnType<UsersService['findByEmail']>> = null;
    if (email) {
      existingUser = await this.users.findByEmail(email);
      if (existingUser) {
        professional = await this.professionals.findOne({ where: { userId: existingUser.id } });
      }
    }
    if (!professional) {
      professional = await this.professionals.save(
        this.professionals.create({
          userId: null,
          displayName,
          bio: null,
          specialtiesJson: stringifySpecialties(specialties),
          photoPath: null,
          publicListing: false,
          soloNetworkId: null,
          soloUnitId: null,
        }),
      );
    } else {
      const mergedSpecs = [
        ...new Set([
          ...parseSpecialtiesJson(professional.specialtiesJson),
          ...specialties,
        ]),
      ];
      professional.specialtiesJson = stringifySpecialties(mergedSpecs);
      await this.professionals.save(professional);
    }

    const link = await this.links.save(
      this.links.create({
        networkId,
        professionalId: professional.id,
        unitId,
        status: 'pending',
        visibleInApp: body.visibleInApp !== false,
        dailyPassPrice: body.dailyPassPrice != null ? String(body.dailyPassPrice) : null,
        removedAt: null,
      }),
    );

    if (professional.userId) {
      link.status = 'active';
      await this.links.save(link);
      await this.partnerAccess.linkUserToUnit(unitId, professional.userId);
      return {
        professionalId: professional.id,
        linkId: link.id,
        unitId,
        alreadyLinked: true as const,
        linkMode: 'immediate' as const,
        inviteUrl: null,
        existingUserName: existingUser?.name ?? professional.displayName,
      };
    }

    const invite = await this.createInviteRow({
      kind: HEALTH_INVITE_CLINIC_PROFESSIONAL,
      networkId,
      professionalId: professional.id,
      linkId: link.id,
      createdByUserId,
    });

    return {
      professionalId: professional.id,
      linkId: link.id,
      unitId,
      linkMode: 'invite' as const,
      alreadyLinked: false as const,
      existingUserName: existingUser?.name ?? null,
      invitedProfessional: {
        displayName,
        email: email ?? null,
        specialties,
        dailyPassPrice: body.dailyPassPrice ?? null,
      },
      ...invite,
    };
  }

  async adminLookupProfessionalEmail(email: string) {
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      return { status: 'empty' as const };
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      return { status: 'invalid' as const };
    }
    const user = await this.users.findByEmail(normalized);
    if (!user) {
      return {
        status: 'new_account' as const,
        message:
          'E-mail livre. O link de convite abre o cadastro no portal movly.saúde (login de profissional).',
      };
    }
    const pro = await this.professionals.findOne({ where: { userId: user.id } });
    if (pro) {
      return {
        status: 'existing_professional' as const,
        userName: user.name,
        professionalName: pro.displayName,
        professionalId: pro.id,
        hasLogin: Boolean(pro.userId),
        message: pro.userId
          ? 'Profissional já tem login — será vinculado à clínica sem novo convite, se ainda não estiver.'
          : 'Perfil profissional existente — gere o convite para concluir o acesso ao portal.',
      };
    }
    return {
      status: 'existing_platform_user' as const,
      userName: user.name,
      message:
        'Usuário já existe na plataforma. O convite associa a conta ao perfil de profissional desta clínica.',
    };
  }

  async adminResendClinicProfessionalInvite(
    networkId: string,
    linkId: string,
    createdByUserId: string | null,
  ) {
    await this.assertHealthClinicNetwork(networkId);
    const trimmed = networkId.trim();
    const link = await this.links.findOne({ where: { id: linkId, networkId: trimmed } });
    if (!link || link.status === 'removed') {
      throw new NotFoundException('Vínculo não encontrado.');
    }
    const pro = await this.professionals.findOne({ where: { id: link.professionalId } });
    if (!pro) throw new NotFoundException('Profissional não encontrado.');
    if (pro.userId) {
      throw new BadRequestException('Este profissional já possui login no portal.');
    }
    const specialties = parseSpecialtiesJson(pro.specialtiesJson ?? null);
    const invite = await this.createInviteRow({
      kind: HEALTH_INVITE_CLINIC_PROFESSIONAL,
      networkId: trimmed,
      professionalId: pro.id,
      linkId: link.id,
      createdByUserId,
    });
    return {
      linkId: link.id,
      professionalId: pro.id,
      invitedProfessional: {
        displayName: pro.displayName,
        email: null,
        specialties,
        dailyPassPrice:
          link.dailyPassPrice != null ? Number(link.dailyPassPrice) : null,
      },
      ...invite,
    };
  }

  async clinicResendClinicProfessionalInvite(
    managerUserId: string,
    networkId: string,
    linkId: string,
  ) {
    await this.assertClinicManager(managerUserId, networkId);
    return this.adminResendClinicProfessionalInvite(networkId, linkId, managerUserId);
  }

  async clinicListProfessionals(userId: string, networkId: string) {
    await this.assertHealthClinicNetwork(networkId);
    const isTeam = await this.healthAccess.isClinicTeamForNetwork(userId, networkId.trim());
    if (!isTeam) {
      const pro = await this.healthAccess.findProfessionalByUserId(userId);
      if (!pro) {
        throw new ForbiddenException('Sem permissão para listar profissionais desta clínica.');
      }
      const link = await this.links.findOne({
        where: { networkId: networkId.trim(), professionalId: pro.id, status: 'active' },
      });
      if (!link) {
        throw new ForbiddenException('Sem permissão para listar profissionais desta clínica.');
      }
    }
    return this.listClinicProfessionalsByNetwork(networkId);
  }

  /**
   * Status das agendas (Google/iCal) dos profissionais vinculados à clínica.
   * Gestor ou secretária da rede. Não expõe tokens nem e-mails de conta Google.
   */
  async clinicProfessionalsCalendarStatus(managerUserId: string, networkId: string) {
    await this.assertHealthClinicNetwork(networkId);
    await this.assertClinicTeam(managerUserId, networkId);
    const trimmed = networkId.trim();
    const linkRows = await this.links.find({
      where: { networkId: trimmed, status: In(['active', 'pending']) },
      order: { createdAt: 'ASC' },
    });
    const rows = await this.mapClinicProfessionalRows(linkRows);
    const proIds = [...new Set(linkRows.map((l) => l.professionalId))];
    const pros = proIds.length ? await this.professionals.find({ where: { id: In(proIds) } }) : [];
    const userIdByProId = new Map(pros.map((p) => [p.id, p.userId ?? null]));
    const userIds = [...new Set([...userIdByProId.values()].filter((u): u is string => Boolean(u)))];
    const connections = userIds.length
      ? await this.calendarConnections.find({
          where: { userId: In(userIds) },
          order: { createdAt: 'ASC' },
        })
      : [];
    const byUser = new Map<string, ProfessionalCalendarConnection[]>();
    for (const c of connections) {
      const list = byUser.get(c.userId) ?? [];
      list.push(c);
      byUser.set(c.userId, list);
    }
    return {
      items: rows.map((row) => {
        const userId = userIdByProId.get(row.professionalId) ?? null;
        const googleRows = userId
          ? (byUser.get(userId) ?? []).filter((c) => c.provider === 'google' && c.status !== 'revoked')
          : [];
        const google =
          googleRows.find((c) => c.status === 'active') ?? googleRows[0] ?? null;
        let googleStatus: 'connected' | 'disconnected' | 'error' | 'no_login';
        if (!userId) googleStatus = 'no_login';
        else if (!google) googleStatus = 'disconnected';
        else if (google.status === 'error') googleStatus = 'error';
        else googleStatus = 'connected';
        return {
          linkId: row.linkId,
          professionalId: row.professionalId,
          userId,
          displayName: row.displayName,
          unitId: row.unitId,
          linkStatus: row.status,
          googleStatus,
          googleLastSyncedAt: google?.lastSyncedAt?.toISOString() ?? null,
          googleLastError: google?.status === 'error' ? (google.lastError ?? null) : null,
        };
      }),
    };
  }

  private async patchClinicProfessionalLink(
    networkId: string,
    linkId: string,
    patch: { visibleInApp?: boolean; dailyPassPrice?: number; status?: 'active' | 'removed' },
  ) {
    const link = await this.links.findOne({ where: { id: linkId, networkId } });
    if (!link) throw new NotFoundException('Vínculo não encontrado.');

    if (patch.visibleInApp !== undefined) link.visibleInApp = patch.visibleInApp;
    if (patch.dailyPassPrice !== undefined) {
      link.dailyPassPrice = String(patch.dailyPassPrice);
      patchUnitInStore(link.unitId, { dailyPassPrice: patch.dailyPassPrice, dailyPassActive: true });
    }
    if (patch.status === 'removed') {
      link.status = 'removed';
      link.removedAt = new Date();
      patchUnitInStore(link.unitId, { dailyPassActive: false });
      // Revoga o login do profissional na unidade da agenda para não deixar acesso órfão
      // (que antes inflava "Equipe"/"Com acesso" da rede na listagem de Parceiros).
      if (link.unitId) {
        await this.partnerAccess.removeAccessForUnit(link.unitId);
      }
    } else if (patch.status === 'active' && link.status !== 'removed') {
      link.status = 'active';
      link.removedAt = null;
    }
    await this.links.save(link);
    return { ok: true };
  }

  async adminRemoveClinicProfessionalLink(networkId: string, linkId: string) {
    await this.assertHealthClinicNetwork(networkId);
    return this.patchClinicProfessionalLink(networkId.trim(), linkId, { status: 'removed' });
  }

  async clinicPatchLink(
    managerUserId: string,
    networkId: string,
    linkId: string,
    patch: {
      visibleInApp?: boolean;
      dailyPassPrice?: number;
      status?: 'active' | 'removed';
      /** Gera (ou renova) link de onboarding do profissional sem login. */
      issueInvite?: boolean;
    },
  ) {
    await this.assertClinicManager(managerUserId, networkId);
    if (patch.issueInvite) {
      return this.adminResendClinicProfessionalInvite(networkId, linkId, managerUserId);
    }
    return this.patchClinicProfessionalLink(networkId, linkId, patch);
  }

  async getInvitePreview(row: PartnerOnboardingInvite) {
    const store = loadStore();
    if (row.kind === HEALTH_INVITE_PROFESSIONAL_SOLO) {
      return {
        networkId: '',
        networkName: 'Profissional movly.saúde',
        expiresAt: row.expiresAt.toISOString(),
        inviteKind: row.kind,
        suggestedPartnerContactName: null,
        suggestedPartnerContactEmail: null,
        healthInviteTarget: 'solo_professional' as const,
      };
    }

    const network = store.networks.find((n) => n.id === row.networkId);
    if (!network) throw new NotFoundException('Rede não encontrada.');

    let subtitle: string | null = null;
    if (row.professionalId) {
      const pro = await this.professionals.findOne({ where: { id: row.professionalId } });
      subtitle = pro?.displayName ?? null;
    }

    return {
      networkId: network.id,
      networkName: network.name,
      expiresAt: row.expiresAt.toISOString(),
      inviteKind: row.kind,
      suggestedPartnerContactName: subtitle,
      suggestedPartnerContactEmail: null,
      healthInviteTarget:
        row.kind === HEALTH_INVITE_CLINIC_MANAGER
          ? ('clinic_manager' as const)
          : row.kind === HEALTH_INVITE_CLINIC_SECRETARY
            ? ('clinic_secretary' as const)
            : ('clinic_professional' as const),
      professionalDisplayName: subtitle,
    };
  }

  /**
   * Onboarding saúde: o CPF é a chave da conta. Se já existir, atualiza dados (incl. e-mail) e segue.
   */
  private async resolveOrUpsertHealthPartnerUser(body: {
    name: string;
    email: string;
    cpf: string;
    mobilePhone: string;
    password: string;
  }): Promise<string> {
    const email = body.email.trim().toLowerCase();
    const cpfNorm = normalizeCpf(body.cpf);
    const partnerProfile = {
      name: body.name,
      email,
      cpf: body.cpf,
      mobilePhone: body.mobilePhone,
      password: body.password,
      roles: [UserRole.PARTNER] as UserRole[],
      strictPartnerProfile: true as const,
    };

    const byEmail = await this.users.findByEmail(email);
    const byCpf =
      cpfNorm && isValidCpf(cpfNorm) ? await this.users.findByCpf(cpfNorm) : null;

    let targetUserId: string | null = null;
    if (byEmail && byCpf) {
      targetUserId = byCpf.id;
    } else if (byCpf) {
      targetUserId = byCpf.id;
    } else if (byEmail) {
      targetUserId = byEmail.id;
    }

    if (targetUserId) {
      await this.users.releaseConflictingPersonFieldsForPartnerOnboarding(
        body.cpf,
        body.mobilePhone,
        targetUserId,
        email,
      );
      await this.users.updateForPartnerInvite(targetUserId, partnerProfile);
      return targetUserId;
    }

    await this.users.releaseConflictingPersonFieldsForPartnerOnboarding(
      body.cpf,
      body.mobilePhone,
      undefined,
      email,
    );
    const created = await this.users.createWithPassword({
      name: body.name,
      email: body.email,
      cpf: body.cpf,
      mobilePhone: body.mobilePhone,
      password: body.password,
      roles: [UserRole.PARTNER],
      strictPartnerProfile: true,
    });
    return created.id;
  }

  /** Convites legados (`onboarding`) em rede saúde seguem o mesmo fluxo dos kinds `health_*`. */
  private resolveHealthInviteEffectiveKind(row: PartnerOnboardingInvite): string {
    if (isHealthPartnerInviteKind(row.kind)) return row.kind;
    if (row.professionalId?.trim() && row.linkId?.trim()) {
      return HEALTH_INVITE_CLINIC_PROFESSIONAL;
    }
    return HEALTH_INVITE_CLINIC_MANAGER;
  }

  async completeHealthInvite(
    row: PartnerOnboardingInvite,
    body: {
      name: string;
      email: string;
      cpf: string;
      mobilePhone: string;
      password: string;
      confirmUpdateExisting?: boolean;
    },
  ) {
    const network = loadStore().networks.find((n) => n.id === row.networkId);
    const onHealthNetwork = Boolean(network && networkMovlyVertical(network) === 'health');
    if (!isHealthPartnerInviteKind(row.kind) && !onHealthNetwork) {
      throw new BadRequestException('Convite inválido.');
    }

    const userId = await this.resolveOrUpsertHealthPartnerUser(body);
    const inviteKind = this.resolveHealthInviteEffectiveKind(row);

    if (inviteKind === HEALTH_INVITE_CLINIC_MANAGER) {
      const networkId = row.networkId.trim();
      if (!networkId) throw new BadRequestException('Rede inválida.');
      const hasAccess = await this.clinicManagers.findOne({ where: { networkId, userId } });
      if (!hasAccess) {
        await this.clinicManagers.save(
          this.clinicManagers.create({ networkId, userId, role: CLINIC_ACCESS_ROLE_MANAGER }),
        );
      }
    } else if (inviteKind === HEALTH_INVITE_CLINIC_SECRETARY) {
      const networkId = row.networkId.trim();
      if (!networkId) throw new BadRequestException('Rede inválida.');
      // Quem já tem acesso (ex.: gestor) mantém o papel atual — nunca rebaixa nem duplica.
      const hasAccess = await this.clinicManagers.findOne({ where: { networkId, userId } });
      if (!hasAccess) {
        await this.clinicManagers.save(
          this.clinicManagers.create({
            networkId,
            userId,
            role: CLINIC_ACCESS_ROLE_SECRETARY,
          }),
        );
      }
    } else if (inviteKind === HEALTH_INVITE_CLINIC_PROFESSIONAL) {
      if (!row.professionalId || !row.linkId) {
        throw new BadRequestException('Convite de profissional incompleto.');
      }
      const link = await this.links.findOne({
        where: { id: row.linkId, professionalId: row.professionalId },
      });
      if (!link) throw new NotFoundException('Vínculo não encontrado.');
      const pro = await this.professionals.findOne({ where: { id: row.professionalId } });
      if (!pro) throw new NotFoundException('Profissional não encontrado.');
      if (pro.userId && pro.userId !== userId) {
        throw new ConflictException('Este perfil profissional já possui outro login.');
      }
      pro.userId = userId;
      pro.displayName = body.name.trim() || pro.displayName;
      await this.professionals.save(pro);
      link.status = 'active';
      await this.links.save(link);
      syncProfessionalUnitNames([link.unitId], pro.displayName);
      await this.partnerAccess.linkUserToUnit(link.unitId, userId);
    } else if (inviteKind === HEALTH_INVITE_PROFESSIONAL_SOLO) {
      const displayName = body.name.trim() || 'Profissional';
      const network = createHealthNetworkInStore(displayName);
      const address = addressHintFromClinicNetwork(network.id);
      const unitId = await createProfessionalUnitInStore({
        networkId: network.id,
        displayName,
        specialties: [],
        address,
        applyCoordinates: (u) => this.unitCoordinates.applyToUnit(u),
      });
      const pro = await this.professionals.save(
        this.professionals.create({
          userId,
          displayName,
          bio: null,
          specialtiesJson: stringifySpecialties([]),
          photoPath: null,
          publicListing: true,
          soloNetworkId: network.id,
          soloUnitId: unitId,
        }),
      );
      await this.partnerAccess.linkUserToUnit(unitId, userId);
      void pro;
    }

    row.usedAt = new Date();
    row.usedByUserId = userId;
    await this.invites.save(row);

    return this.partnerAuth.issueTokensForUserId(userId);
  }

  async updateMyProfile(
    userId: string,
    patch: {
      displayName?: string;
      bio?: string | null;
      specialties?: string[];
      publicListing?: boolean;
    },
  ) {
    const pro = await this.healthAccess.findProfessionalByUserId(userId);
    if (!pro) {
      throw new ForbiddenException('Conta não é de profissional de saúde.');
    }
    if (patch.displayName !== undefined) {
      const name = patch.displayName.trim();
      if (!name) throw new BadRequestException('Informe o nome.');
      pro.displayName = name;
      if (pro.soloUnitId) {
        patchUnitInStore(pro.soloUnitId, { unitName: name, description: `${name} · movly.saúde` });
      }
      // Unidades de vínculo com clínica também exibem o nome do profissional.
      const proLinks = await this.healthAccess.listActiveLinksForProfessional(pro.id);
      syncProfessionalUnitNames(
        proLinks.map((l) => l.unitId),
        name,
      );
      const store = loadStore();
      const network = pro.soloNetworkId
        ? store.networks.find((n) => n.id === pro.soloNetworkId)
        : undefined;
      if (pro.soloNetworkId) {
        updateStore((s) => {
          const idx = s.networks.findIndex((n) => n.id === pro.soloNetworkId);
          if (idx >= 0) s.networks[idx] = { ...s.networks[idx]!, name };
        });
      }
    }
    if (patch.bio !== undefined) pro.bio = patch.bio;
    if (patch.specialties !== undefined) {
      pro.specialtiesJson = stringifySpecialties(patch.specialties);
      const modalities = patch.specialties.length ? patch.specialties : ['Atendimento'];
      if (pro.soloUnitId) {
        patchUnitInStore(pro.soloUnitId, {
          modalities,
          dailyPassModalities: modalities,
        });
      }
    }
    if (patch.publicListing !== undefined) pro.publicListing = patch.publicListing;

    await this.professionals.save(pro);
    return this.getMyProfile(userId);
  }

  async getMyProfile(userId: string) {
    const pro = await this.healthAccess.findProfessionalByUserId(userId);
    if (!pro) throw new NotFoundException('Profissional não encontrado.');
    const links = await this.healthAccess.listActiveLinksForProfessional(pro.id);
    const store = readStore();
    const clinics = links
      .filter((l) => l.status !== 'removed')
      .map((l) => {
        const network = store.networks.find((n) => n.id === l.networkId);
        return {
          linkId: l.id,
          networkId: l.networkId,
          networkName: network?.name ?? l.networkId,
          unitId: l.unitId,
          status: l.status,
          visibleInApp: l.visibleInApp,
        };
      });
    return {
      ...this.mapProfessionalPublic(pro),
      clinics,
    };
  }

  private mapProfessionalPublic(pro: HealthProfessional) {
    return {
      id: pro.id,
      displayName: pro.displayName,
      bio: pro.bio,
      specialties: parseSpecialtiesJson(pro.specialtiesJson),
      photoUrl: this.professionalPhotoPublicUrl(pro.photoPath),
      publicListing: pro.publicListing,
      soloNetworkId: pro.soloNetworkId,
      soloUnitId: pro.soloUnitId,
    };
  }

  private professionalPhotoPublicUrl(photoPath: string | null | undefined): string | null {
    const ref = photoPath?.trim();
    if (!ref) return null;
    if (isRemotePhotoUrl(ref)) return normalizeNextcloudPublicUrl(ref);
    return ref;
  }

  async catalogList(filters?: { city?: string; q?: string }) {
    const store = readStore();
    const city = filters?.city?.trim().toLowerCase();
    const q = filters?.q?.trim().toLowerCase();

    const professionals = await this.professionals.find();
    const allLinks = await this.links.find({
      where: { visibleInApp: true, status: In(['active', 'removed']) },
    });
    const linksByPro = new Map<string, ClinicProfessionalLink[]>();
    for (const link of allLinks) {
      const list = linksByPro.get(link.professionalId) ?? [];
      list.push(link);
      linksByPro.set(link.professionalId, list);
    }

    const items: Array<{
      professionalId: string;
      displayName: string;
      bio: string | null;
      photoUrl: string | null;
      specialties: string[];
      kind: 'solo' | 'clinic';
      unitId: string;
      networkId: string | null;
      networkName: string | null;
      city: string;
      dailyPassPrice: number;
    }> = [];

    for (const pro of professionals) {
      const specialties = parseSpecialtiesJson(pro.specialtiesJson);
      const hay = `${pro.displayName} ${specialties.join(' ')}`.toLowerCase();

      if (pro.publicListing && pro.soloUnitId) {
        const unit = store.units.find((u) => u.id === pro.soloUnitId);
        if (!unit) continue;
        if (city && unit.city.toLowerCase() !== city) continue;
        if (q && !hay.includes(q) && !unit.city.toLowerCase().includes(q)) continue;
        items.push({
          professionalId: pro.id,
          displayName: pro.displayName,
          bio: pro.bio,
          photoUrl: this.professionalPhotoPublicUrl(pro.photoPath),
          specialties,
          kind: 'solo',
          unitId: unit.id,
          networkId: pro.soloNetworkId,
          networkName: null,
          city: unit.city,
          dailyPassPrice: unit.dailyPassPrice,
        });
      }

      const links = linksByPro.get(pro.id) ?? [];
      for (const link of links) {
        const unit = store.units.find((u) => u.id === link.unitId);
        if (!unit) continue;
        const network = store.networks.find((n) => n.id === link.networkId);
        if (city && unit.city.toLowerCase() !== city) continue;
        const label = `${pro.displayName} ${network?.name ?? ''}`.toLowerCase();
        if (q && !label.includes(q) && !hay.includes(q)) continue;
        items.push({
          professionalId: pro.id,
          displayName: pro.displayName,
          bio: pro.bio,
          photoUrl: this.professionalPhotoPublicUrl(pro.photoPath),
          specialties,
          kind: 'clinic',
          unitId: unit.id,
          networkId: link.networkId,
          networkName: network?.name ?? null,
          city: unit.city,
          dailyPassPrice: link.dailyPassPrice != null ? Number(link.dailyPassPrice) : unit.dailyPassPrice,
        });
      }
    }

    const coveredUnitIds = new Set(items.map((i) => i.unitId));
    for (const unit of store.units) {
      if (coveredUnitIds.has(unit.id)) continue;
      const network = store.networks.find((n) => n.id === unit.networkId);
      if (!network || networkMovlyVertical(network) !== 'health') continue;
      const specialties = unit.modalities ?? [];
      const displayName = unit.unitName?.trim() || network.name;
      const hay =
        `${displayName} ${network.name} ${specialties.join(' ')} ${unit.neighborhood}`.toLowerCase();
      if (city && unit.city.toLowerCase() !== city) continue;
      if (q && !hay.includes(q) && !unit.city.toLowerCase().includes(q)) continue;
      items.push({
        professionalId: `unit-fallback:${unit.id}`,
        displayName,
        bio: unit.description?.trim() || null,
        photoUrl: null,
        specialties,
        kind: 'clinic',
        unitId: unit.id,
        networkId: unit.networkId,
        networkName: network.name,
        city: unit.city,
        dailyPassPrice: unit.dailyPassPrice,
      });
    }

    items.sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'));
    return { professionals: items };
  }

  async catalogDetail(professionalId: string) {
    const pro = await this.professionals.findOne({ where: { id: professionalId } });
    if (!pro) throw new NotFoundException('Profissional não encontrado.');
    const list = await this.catalogList();
    const entries = list.professionals.filter((p) => p.professionalId === professionalId);
    if (!entries.length) throw new NotFoundException('Profissional não disponível no app.');
    return {
      ...this.mapProfessionalPublic(pro),
      offerings: entries,
    };
  }
}
