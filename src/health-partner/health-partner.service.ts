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
import { ClinicManagerAccess } from './clinic-manager-access.entity';
import { ClinicProfessionalLink } from './clinic-professional-link.entity';
import { HealthProfessional } from './health-professional.entity';
import {
  HEALTH_INVITE_CLINIC_MANAGER,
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
} from './health-store.util';
import { updateStore } from '../partner/store';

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
    const store = loadStore();
    const managedClinics = resolved.health.clinicManagerNetworkIds.map((networkId) => {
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
    return this.createInviteRow({
      kind: HEALTH_INVITE_CLINIC_MANAGER,
      networkId: trimmed,
      createdByUserId,
    });
  }

  async assertClinicManager(userId: string, networkId: string) {
    const ok = await this.healthAccess.isClinicManagerForNetwork(userId, networkId);
    if (!ok) {
      throw new ForbiddenException('Apenas gestores da clínica podem executar esta ação.');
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
    const isManager = await this.healthAccess.isClinicManagerForNetwork(userId, networkId);
    if (!isManager) {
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
        row.kind === HEALTH_INVITE_CLINIC_MANAGER ? ('clinic_manager' as const) : ('clinic_professional' as const),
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
        await this.clinicManagers.save(this.clinicManagers.create({ networkId, userId }));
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
    return this.mapProfessionalPublic(pro);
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
