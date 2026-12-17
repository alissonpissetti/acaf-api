import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { Brackets, Repository } from 'typeorm';
import { NextcloudService } from '../storage/nextcloud.service';
import { isAvatarColorId, pickAvatarColor } from './avatar-colors';
import { JobPosition } from '../access-control/job-position.entity';
import { UserGroup } from '../access-control/user-group.entity';
import { UnitPartnerAccess } from '../platform-users/unit-partner-access.entity';
import { connectFallbackMemberEmail } from '../asaas/connect-checkout-identity';
import { CompanyAccess } from '../corporate/company-access.entity';
import { Company } from '../corporate/company.entity';
import { loadStore } from '../partner/store';
import { purgeHolderFromPartnerStore } from '../partner/purgeHolderFromStore';
import { PermissionsService } from '../access-control/access-control.service';
import { AssociationsService } from '../associations/associations.service';
import { associationPartnersPermissionKey } from '../associations/association-permissions';
import { Association } from '../associations/association.entity';
import { User, UserRole, userHasRole } from './user.entity';
import {
  formatCpf,
  formatCnpj,
  formatMobilePhone,
  isValidCpf,
  isValidMobilePhone,
  normalizeCpf,
  normalizeMobilePhone,
} from './person.utils';

export type SafeUser = {
  id: string;
  name: string;
  email: string;
  cpf: string | null;
  mobilePhone: string | null;
  roles: UserRole[];
  roleLabels: string[];
  userGroupId: string | null;
  userGroupName: string | null;
  jobPositionId: string | null;
  jobPositionName: string | null;
  associationId: string | null;
  associationSlug: string | null;
  associationName: string | null;
  avatarUrl: string | null;
  avatarColor: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type UserAccessContext = {
  roles: UserRole[];
  roleLabels: string[];
  permissionKeys: string[];
  userGroup: { id: string; name: string } | null;
  association: { id: string; name: string; slug: string } | null;
  partnerNetworks: Array<{
    networkId: string;
    networkName: string;
    units: Array<{ unitId: string; unitName: string }>;
  }>;
  companies: Array<{
    companyId: string;
    name: string;
    status: string;
    cnpj: string | null;
  }>;
};

function mergeRoles(existing: UserRole[] | undefined, next: UserRole[]): UserRole[] {
  return [...new Set([...(existing ?? []), ...next])];
}

function normalizeRoles(raw: unknown): UserRole[] {
  if (Array.isArray(raw)) return raw.filter(Boolean) as UserRole[];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed.filter(Boolean) as UserRole[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function roleLabelsFor(roles: UserRole[]): string[] {
  const labels: string[] = [];
  if (roles.includes(UserRole.ADMIN)) labels.push('Console admin');
  if (roles.includes(UserRole.MEMBER)) labels.push('Cliente');
  if (roles.includes(UserRole.CORPORATE)) labels.push('Gestor corporativo');
  if (roles.includes(UserRole.PARTNER)) labels.push('Portal parceiro');
  if (!labels.length) labels.push('Usuário');
  return labels;
}

@Injectable()
export class UsersService implements OnModuleInit {
  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(UserGroup)
    private readonly userGroups: Repository<UserGroup>,
    @InjectRepository(JobPosition)
    private readonly jobPositions: Repository<JobPosition>,
    @InjectRepository(UnitPartnerAccess)
    private readonly partnerAccess: Repository<UnitPartnerAccess>,
    @InjectRepository(Association)
    private readonly associations: Repository<Association>,
    @InjectRepository(CompanyAccess)
    private readonly companyAccess: Repository<CompanyAccess>,
    @InjectRepository(Company)
    private readonly companies: Repository<Company>,
    private readonly config: ConfigService,
    private readonly storage: NextcloudService,
    private readonly permissionsService: PermissionsService,
    private readonly associationsService: AssociationsService,
  ) {}

  async onModuleInit() {
    const count = await this.users.count();
    if (count > 0) return;

    const email = this.config.get<string>('ADMIN_EMAIL');
    const password = this.config.get<string>('ADMIN_PASSWORD');
    if (!email || !password) return;

    await this.create({
      name: 'Administrador',
      email,
      password,
      roles: [UserRole.ADMIN],
    });
  }

  toSafeUser(user: User): SafeUser {
    const roles = normalizeRoles(user.roles);
    if (!roles.length && user.passwordHash) {
      roles.push(UserRole.ADMIN);
    }
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      cpf: user.cpf ? formatCpf(user.cpf) : null,
      mobilePhone: user.mobilePhone ? formatMobilePhone(user.mobilePhone) : null,
      roles,
      roleLabels: roleLabelsFor(roles),
      userGroupId: user.userGroupId ?? null,
      userGroupName: null,
      jobPositionId: user.jobPositionId ?? null,
      jobPositionName: null,
      associationId: user.associationId ?? null,
      associationSlug: null,
      associationName: null,
      avatarUrl: user.avatarUrl ?? null,
      avatarColor: user.avatarColor ?? pickAvatarColor(user.id),
      active: user.active,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  async toSafeUserDetailed(user: User): Promise<SafeUser> {
    const base = this.toSafeUser(user);
    if (user.userGroupId) {
      const group = await this.userGroups.findOne({ where: { id: user.userGroupId } });
      base.userGroupName = group?.name ?? null;
    }
    if (user.jobPositionId) {
      const position = await this.jobPositions.findOne({ where: { id: user.jobPositionId } });
      base.jobPositionName = position?.name ?? null;
    }
    if (user.associationId) {
      const association = await this.associations.findOne({ where: { id: user.associationId } });
      if (association) {
        base.associationSlug = association.slug;
        base.associationName = association.name;
      }
    }
    return base;
  }

  async findAll(): Promise<SafeUser[]> {
    const rows = await this.users.find({ order: { name: 'ASC' } });
    return Promise.all(rows.map((user) => this.toSafeUserDetailed(user)));
  }

  async listByAssociationId(associationId: string): Promise<SafeUser[]> {
    const rows = await this.users.find({
      where: { associationId },
      order: { name: 'ASC' },
    });
    return Promise.all(rows.map((user) => this.toSafeUserDetailed(user)));
  }

  async findByEmail(email: string): Promise<User | null> {
    const normalized = String(email ?? '').trim().toLowerCase();
    if (!normalized) return null;
    return this.users.findOne({
      where: { email: normalized },
      select: this.authSelectFields(),
    });
  }

  async findByMobilePhone(mobilePhone: string): Promise<User | null> {
    const digits = normalizeMobilePhone(mobilePhone);
    if (!isValidMobilePhone(digits)) return null;
    return this.users.findOne({
      where: { mobilePhone: digits },
      select: this.authSelectFields(),
    });
  }

  async resetPasswordById(userId: string, newPassword: string): Promise<void> {
    if (newPassword.length < 6) {
      throw new BadRequestException('Informe uma senha com ao menos 6 caracteres.');
    }

    const user = await this.users.findOne({
      where: { id: userId },
      select: ['id', 'passwordHash'],
    });
    if (!user) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    user.passwordHash = await bcrypt.hash(newPassword, 10);
    await this.users.save(user);
  }

  private authSelectFields(): (keyof User)[] {
    return [
      'id',
      'name',
      'email',
      'cpf',
      'mobilePhone',
      'passwordHash',
      'roles',
      'userGroupId',
      'jobPositionId',
      'associationId',
      'avatarUrl',
      'avatarColor',
      'active',
      'createdAt',
      'updatedAt',
    ];
  }

  async findById(id: string): Promise<User | null> {
    return this.users.findOne({ where: { id } });
  }

  async findByCpf(cpf: string): Promise<User | null> {
    const digits = normalizeCpf(cpf);
    if (digits.length !== 11) return null;
    return this.users.findOne({
      where: { cpf: digits },
      select: [
        'id',
        'name',
        'email',
        'cpf',
        'mobilePhone',
        'passwordHash',
        'roles',
        'userGroupId',
        'jobPositionId',
        'active',
        'createdAt',
        'updatedAt',
      ],
    });
  }

  async findByLogin(login: string): Promise<User | null> {
    const trimmed = login.trim().toLowerCase();
    const cpf = normalizeCpf(login);
    if (cpf.length === 11) {
      return this.findByCpf(cpf);
    }
    const phone = normalizeMobilePhone(login);
    if (isValidMobilePhone(phone)) {
      return this.findByMobilePhone(phone);
    }
    return this.findByEmail(trimmed);
  }

  /** Nome com pelo menos duas partes (ex.: nome e sobrenome). */
  assertFullName(name: string): void {
    const parts = name
      .trim()
      .split(/\s+/)
      .filter((p) => p.length > 0);
    if (parts.length < 2) {
      throw new BadRequestException('Informe o nome completo (nome e sobrenome).');
    }
  }

  private assertPartnerSignupEmail(email: string): void {
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
      throw new BadRequestException('Informe um e-mail válido.');
    }
  }

  private assertPartnerSignupPassword(password: string): void {
    if (password.length < 8) {
      throw new BadRequestException('A senha deve ter ao menos 8 caracteres.');
    }
    if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
      throw new BadRequestException('A senha deve conter ao menos uma letra e um número.');
    }
  }

  private resolvePersonFields(input: { cpf?: string; mobilePhone?: string }, required = false) {
    const cpfRaw = input.cpf !== undefined ? normalizeCpf(input.cpf) : undefined;
    const phoneRaw =
      input.mobilePhone !== undefined ? normalizeMobilePhone(input.mobilePhone) : undefined;

    if (required) {
      if (!cpfRaw) throw new BadRequestException('Informe o CPF.');
      if (!phoneRaw) throw new BadRequestException('Informe o celular.');
    }

    if (cpfRaw && !isValidCpf(cpfRaw)) {
      throw new BadRequestException('CPF inválido.');
    }

    if (phoneRaw && !isValidMobilePhone(phoneRaw)) {
      throw new BadRequestException('Informe um celular válido com DDD (11 dígitos).');
    }

    return {
      cpf: cpfRaw || null,
      mobilePhone: phoneRaw || null,
    };
  }

  private async assertUniquePersonFields(
    cpf: string | undefined,
    mobilePhone: string | undefined,
    excludeId?: string,
  ) {
    if (cpf) {
      const existingCpf = await this.users.findOne({ where: { cpf } });
      if (existingCpf && existingCpf.id !== excludeId) {
        throw new ConflictException('CPF já cadastrado.');
      }
    }
    if (mobilePhone) {
      const existingPhone = await this.users.findOne({ where: { mobilePhone } });
      if (existingPhone && existingPhone.id !== excludeId) {
        throw new ConflictException('Celular já cadastrado.');
      }
    }
  }

  /** E-mail sintético para liberar login duplicado sem apagar a conta (mesma pessoa, outro produto). */
  private releasedPartnerLoginEmail(userId: string): string {
    return `released+${userId.replace(/-/g, '')}@login.movly.internal`;
  }

  /**
   * Onboarding parceiro com confirmação: libera CPF/celular/e-mail em outra conta para
   * gravar no usuário-alvo (ex.: cliente MEMBER com mesmo CPF antes do vínculo PARTNER).
   */
  async releaseConflictingPersonFieldsForPartnerOnboarding(
    cpf: string,
    mobilePhone: string,
    targetUserId?: string,
    email?: string,
  ): Promise<void> {
    const cpfNorm = normalizeCpf(cpf);
    const phoneNorm = normalizeMobilePhone(mobilePhone);

    if (email) {
      const emailNorm = email.trim().toLowerCase();
      if (emailNorm) {
        const emailHolder = await this.findByEmail(emailNorm);
        if (emailHolder && emailHolder.id !== targetUserId) {
          emailHolder.email = this.releasedPartnerLoginEmail(emailHolder.id);
          await this.users.save(emailHolder);
        }
      }
    }

    if (phoneNorm && isValidMobilePhone(phoneNorm)) {
      const phoneHolder = await this.findByMobilePhone(phoneNorm);
      if (phoneHolder && phoneHolder.id !== targetUserId) {
        phoneHolder.mobilePhone = null;
        await this.users.save(phoneHolder);
      }
    }

    if (cpfNorm && isValidCpf(cpfNorm)) {
      const cpfHolder = await this.findByCpf(cpfNorm);
      if (cpfHolder && cpfHolder.id !== targetUserId) {
        cpfHolder.cpf = null;
        await this.users.save(cpfHolder);
      }
    }
  }

  async findPersonFieldHolderIds(
    cpf: string,
    mobilePhone: string,
    excludeUserId?: string,
  ): Promise<{ cpfUserId: string | null; phoneUserId: string | null }> {
    const cpfNorm = normalizeCpf(cpf);
    const phoneNorm = normalizeMobilePhone(mobilePhone);
    let cpfUserId: string | null = null;
    let phoneUserId: string | null = null;

    if (cpfNorm && isValidCpf(cpfNorm)) {
      const holder = await this.findByCpf(cpfNorm);
      if (holder && holder.id !== excludeUserId) cpfUserId = holder.id;
    }
    if (phoneNorm && isValidMobilePhone(phoneNorm)) {
      const holder = await this.findByMobilePhone(phoneNorm);
      if (holder && holder.id !== excludeUserId) phoneUserId = holder.id;
    }

    return { cpfUserId, phoneUserId };
  }

  async search(query: string, limit = 12): Promise<SafeUser[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      throw new BadRequestException('Informe ao menos 2 caracteres para buscar.');
    }

    const cpfDigits = normalizeCpf(trimmed);
    const phoneDigits = normalizeMobilePhone(trimmed);
    const q = `%${trimmed.toLowerCase()}%`;
    const qb = this.users
      .createQueryBuilder('user')
      .where('user.active = :active', { active: true })
      .orderBy('user.name', 'ASC')
      .take(limit);

    qb.andWhere(
      new Brackets((where) => {
        where.where('LOWER(user.name) LIKE :nameQ', { nameQ: q });
        where.orWhere('LOWER(user.email) LIKE :emailQ', { emailQ: q });
        if (cpfDigits.length >= 3) {
          where.orWhere('user.cpf LIKE :cpfQ', { cpfQ: `${cpfDigits}%` });
        }
        if (phoneDigits.length >= 4) {
          where.orWhere('user.mobilePhone LIKE :phoneQ', { phoneQ: `${phoneDigits}%` });
        }
      }),
    );

    const rows = await qb.getMany();
    return Promise.all(rows.map((user) => this.toSafeUserDetailed(user)));
  }

  async create(input: {
    name: string;
    email: string;
    password?: string;
    cpf?: string;
    mobilePhone?: string;
    roles?: UserRole[];
    userGroupId?: string | null;
    jobPositionId?: string | null;
  }): Promise<SafeUser> {
    const email = input.email.toLowerCase().trim();
    const existing = await this.users.findOne({ where: { email } });
    if (existing) {
      throw new ConflictException('E-mail já cadastrado.');
    }

    let cpf: string | null = null;
    let mobilePhone: string | null = null;
    if (input.cpf !== undefined || input.mobilePhone !== undefined) {
      const person = this.resolvePersonFields({
        cpf: input.cpf ?? '',
        mobilePhone: input.mobilePhone ?? '',
      });
      cpf = person.cpf ?? null;
      mobilePhone = person.mobilePhone ?? null;
      await this.assertUniquePersonFields(cpf ?? undefined, mobilePhone ?? undefined);
    }

    let passwordHash: string | null = null;
    if (input.password) {
      if (input.password.length < 6) {
        throw new BadRequestException('Informe uma senha com ao menos 6 caracteres.');
      }
      passwordHash = await bcrypt.hash(input.password, 10);
    } else if (input.roles?.includes(UserRole.ADMIN)) {
      throw new BadRequestException('Informe uma senha para usuários do console admin.');
    }

    const user = this.users.create({
      name: input.name.trim(),
      email,
      cpf,
      mobilePhone,
      passwordHash,
      roles: input.roles?.length ? input.roles : [UserRole.ADMIN],
      userGroupId: input.userGroupId ?? null,
      jobPositionId: input.jobPositionId ?? null,
      active: true,
    });

    const saved = await this.users.save(user);
    saved.avatarColor = pickAvatarColor(saved.id);
    await this.users.save(saved);
    return this.toSafeUserDetailed(saved);
  }

  async ensureAvatarColor(user: User): Promise<User> {
    if (user.avatarColor && isAvatarColorId(user.avatarColor)) {
      return user;
    }

    user.avatarColor = pickAvatarColor(user.id);
    return this.users.save(user);
  }

  async updateMyProfile(userId: string, patch: { avatarColor?: string }) {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuário não encontrado.');

    if (patch.avatarColor !== undefined) {
      if (!isAvatarColorId(patch.avatarColor)) {
        throw new BadRequestException('Cor de avatar inválida.');
      }
      user.avatarColor = patch.avatarColor;
    }

    const saved = await this.users.save(user);
    return this.toSafeUserDetailed(saved);
  }

  /**
   * Garante cliente (MEMBER) para checkout Connect sem login — CPF, e-mail e celular como chaves estáveis.
   */
  async ensureConnectMemberUser(input: {
    name: string;
    email?: string;
    cpf?: string;
    mobilePhone?: string;
  }): Promise<string> {
    const name = input.name.trim();
    if (!name) {
      throw new BadRequestException('Informe o nome do titular.');
    }

    const cpf = input.cpf ? normalizeCpf(input.cpf) : undefined;
    if (cpf && !isValidCpf(cpf)) {
      throw new BadRequestException('CPF inválido.');
    }

    const phone = input.mobilePhone ? normalizeMobilePhone(input.mobilePhone) : undefined;
    if (phone && !isValidMobilePhone(phone)) {
      throw new BadRequestException('Informe um celular válido com DDD (11 dígitos).');
    }

    let user: User | null = null;
    if (cpf) {
      user = await this.findByCpf(cpf);
    }
    if (!user && phone) {
      user = await this.findByMobilePhone(phone);
    }
    const email = input.email?.trim().toLowerCase();
    if (!user && email) {
      user = await this.findByEmail(email);
    }

    if (!user) {
      const resolvedEmail = email || connectFallbackMemberEmail(name);
      const saved = await this.users.save(
        this.users.create({
          name,
          email: resolvedEmail,
          cpf: cpf && isValidCpf(cpf) ? cpf : null,
          mobilePhone: phone ?? null,
          passwordHash: null,
          roles: [UserRole.MEMBER],
          active: true,
          avatarColor: pickAvatarColor(resolvedEmail),
        }),
      );
      return saved.id;
    }

    user.name = name;
    if (cpf && isValidCpf(cpf) && !user.cpf) user.cpf = cpf;
    if (phone && !user.mobilePhone) user.mobilePhone = phone;
    user.roles = mergeRoles(normalizeRoles(user.roles), [UserRole.MEMBER]);
    if (!user.active) user.active = true;
    await this.users.save(user);
    return user.id;
  }

  async ensureMemberUser(input: {
    name: string;
    email: string;
    cpf?: string;
  }): Promise<string> {
    const email = input.email.toLowerCase().trim();
    if (!email) {
      throw new BadRequestException('E-mail do cliente é obrigatório para sincronizar usuários.');
    }

    let user = await this.findByEmail(email);
    const cpf = input.cpf ? normalizeCpf(input.cpf) : undefined;

    if (!user && cpf) {
      user = await this.findByCpf(cpf);
    }

    if (!user) {
      const saved = await this.users.save(
        this.users.create({
          name: input.name.trim(),
          email,
          cpf: cpf && isValidCpf(cpf) ? cpf : null,
          mobilePhone: null,
          passwordHash: null,
          roles: [UserRole.MEMBER],
          active: true,
          avatarColor: pickAvatarColor(email),
        }),
      );
      return saved.id;
    }

    user.name = input.name.trim();
    if (cpf && isValidCpf(cpf) && !user.cpf) user.cpf = cpf;
    user.roles = mergeRoles(normalizeRoles(user.roles), [UserRole.MEMBER]);
    await this.users.save(user);
    return user.id;
  }

  /** Atualiza perfil e senha no fluxo de convite do portal corporativo (usuário já existente). */
  async updateForCorporateInvite(
    userId: string,
    input: {
      name: string;
      cpf: string;
      mobilePhone: string;
      password: string;
    },
  ): Promise<SafeUser> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    if (input.password.length < 6) {
      throw new BadRequestException('Informe uma senha com ao menos 6 caracteres.');
    }

    const cpf = normalizeCpf(input.cpf);
    if (!isValidCpf(cpf)) {
      throw new BadRequestException('CPF inválido.');
    }

    const person = this.resolvePersonFields(
      { cpf: input.cpf, mobilePhone: input.mobilePhone },
      true,
    );

    user.name = input.name.trim();
    user.cpf = person.cpf ?? cpf;
    user.mobilePhone = person.mobilePhone ?? null;
    user.passwordHash = await bcrypt.hash(input.password, 10);
    user.roles = mergeRoles(normalizeRoles(user.roles), [UserRole.CORPORATE]);
    user.active = true;

    await this.assertUniquePersonFields(user.cpf ?? undefined, user.mobilePhone ?? undefined, userId);

    const saved = await this.users.save(user);
    return this.toSafeUserDetailed(saved);
  }

  /** Atualiza perfil e senha no fluxo de convite do portal parceiro (usuário já existente). */
  async updateForPartnerInvite(
    userId: string,
    input: {
      name: string;
      email?: string;
      cpf: string;
      mobilePhone: string;
      password: string;
      roles?: UserRole[];
      strictPartnerProfile?: boolean;
    },
  ): Promise<SafeUser> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    if (input.strictPartnerProfile) {
      this.assertFullName(input.name);
      this.assertPartnerSignupPassword(input.password);
    }

    const cpf = normalizeCpf(input.cpf);
    if (!isValidCpf(cpf)) {
      throw new BadRequestException('CPF inválido.');
    }

    const person = this.resolvePersonFields(
      { cpf: input.cpf, mobilePhone: input.mobilePhone },
      Boolean(input.strictPartnerProfile),
    );

    if (input.email !== undefined) {
      const nextEmail = input.email.toLowerCase().trim();
      if (input.strictPartnerProfile) {
        this.assertPartnerSignupEmail(nextEmail);
      }
      if (nextEmail !== user.email) {
        const emailHolder = await this.users.findOne({ where: { email: nextEmail } });
        if (emailHolder && emailHolder.id !== userId) {
          if (input.strictPartnerProfile) {
            emailHolder.email = this.releasedPartnerLoginEmail(emailHolder.id);
            await this.users.save(emailHolder);
          } else {
            throw new ConflictException('E-mail já cadastrado em outra conta.');
          }
        }
        user.email = nextEmail;
      }
    }

    user.name = input.name.trim();
    user.cpf = person.cpf ?? cpf;
    user.mobilePhone = person.mobilePhone ?? null;
    user.passwordHash = await bcrypt.hash(input.password, 10);
    user.roles = mergeRoles(
      normalizeRoles(user.roles),
      input.roles?.length ? input.roles : [UserRole.PARTNER],
    );
    user.active = true;

    await this.assertUniquePersonFields(user.cpf ?? undefined, user.mobilePhone ?? undefined, userId);

    const saved = await this.users.save(user);
    return this.toSafeUserDetailed(saved);
  }

  async createWithPassword(input: {
    name: string;
    email: string;
    cpf: string;
    password: string;
    mobilePhone?: string;
    roles?: UserRole[];
    /** Validações extras de cadastro self-service (onboarding parceiro). */
    strictPartnerProfile?: boolean;
  }): Promise<SafeUser> {
    const cpf = normalizeCpf(input.cpf);
    if (!isValidCpf(cpf)) throw new BadRequestException('CPF inválido.');

    if (input.strictPartnerProfile) {
      this.assertFullName(input.name);
      this.assertPartnerSignupEmail(input.email);
      this.assertPartnerSignupPassword(input.password);
      const person = this.resolvePersonFields(
        { cpf: input.cpf, mobilePhone: input.mobilePhone ?? '' },
        true,
      );
      return this.create({
        name: input.name,
        email: input.email,
        password: input.password,
        cpf: person.cpf ?? cpf,
        mobilePhone: person.mobilePhone ?? undefined,
        roles: input.roles?.length ? input.roles : [UserRole.ADMIN],
      });
    }

    return this.create({
      ...input,
      cpf,
      roles: input.roles?.length ? input.roles : [UserRole.ADMIN],
    });
  }

  async update(
    id: string,
    patch: {
      name?: string;
      cpf?: string;
      mobilePhone?: string;
      active?: boolean;
      password?: string;
      roles?: UserRole[];
      userGroupId?: string | null;
      jobPositionId?: string | null;
      associationId?: string | null;
    },
  ): Promise<SafeUser> {
    const user = await this.users.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    if (patch.name !== undefined) user.name = patch.name.trim();
    if (patch.active !== undefined) user.active = patch.active;
    if (patch.roles !== undefined) user.roles = patch.roles;
    if (patch.userGroupId !== undefined) user.userGroupId = patch.userGroupId;
    if (patch.jobPositionId !== undefined) user.jobPositionId = patch.jobPositionId;
    if (patch.password) {
      user.passwordHash = await bcrypt.hash(patch.password, 10);
    }

    let associationLinked: Association | null = null;
    if (patch.associationId !== undefined) {
      const raw = patch.associationId;
      if (raw === null || raw === '') {
        user.associationId = null;
      } else {
        const association = await this.associations.findOne({ where: { id: raw } });
        if (!association) {
          throw new BadRequestException('Associação não encontrada.');
        }
        if (!association.active) {
          throw new BadRequestException('Associação inativa.');
        }
        user.associationId = association.id;
        associationLinked = association;
      }
    }

    if (patch.cpf !== undefined) {
      const cpf = normalizeCpf(patch.cpf);
      if (!cpf) {
        user.cpf = null;
      } else if (!isValidCpf(cpf)) {
        throw new BadRequestException('CPF inválido.');
      } else {
        user.cpf = cpf;
      }
    }

    if (patch.mobilePhone !== undefined) {
      const mobilePhone = normalizeMobilePhone(patch.mobilePhone);
      if (!mobilePhone) {
        user.mobilePhone = null;
      } else if (!isValidMobilePhone(mobilePhone)) {
        throw new BadRequestException('Informe um celular válido com DDD (11 dígitos).');
      } else {
        user.mobilePhone = mobilePhone;
      }
    }

    await this.assertUniquePersonFields(user.cpf ?? undefined, user.mobilePhone ?? undefined, id);

    const saved = await this.users.save(user);

    if (associationLinked) {
      await this.associationsService.ensurePartnersPermission(
        associationLinked.slug,
        associationLinked.name,
      );
      const permKey = associationPartnersPermissionKey(associationLinked.slug);
      await this.permissionsService.ensureUserAssociationPortalAccess(
        saved.id,
        { slug: associationLinked.slug, name: associationLinked.name },
        permKey,
      );
    }

    return this.toSafeUserDetailed(saved);
  }

  async validatePassword(user: User, password: string): Promise<boolean> {
    if (!user.passwordHash) return false;
    return bcrypt.compare(password, user.passwordHash);
  }

  assertAdminAccess(user: User) {
    if (!user.active || !userHasRole(user, UserRole.ADMIN)) {
      throw new UnauthorizedException('E-mail ou senha inválidos.');
    }
  }

  async uploadAvatar(userId: string, file: Express.Multer.File, actingUserId: string) {
    if (userId !== actingUserId) {
      throw new BadRequestException('Você só pode alterar o avatar do seu próprio usuário.');
    }

    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuário não encontrado.');

    const { publicUrl, path } = await this.storage.uploadUserAvatar(userId, file);
    user.avatarUrl = publicUrl;
    user.avatarStoragePath = path;
    await this.users.save(user);
    return this.toSafeUserDetailed(user);
  }

  async removeAvatar(userId: string, actingUserId: string) {
    if (userId !== actingUserId) {
      throw new BadRequestException('Você só pode alterar o avatar do seu próprio usuário.');
    }

    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuário não encontrado.');

    await this.storage.deleteUserAvatarForUser(userId, user.avatarStoragePath);
    user.avatarUrl = null;
    user.avatarStoragePath = null;
    await this.users.save(user);
    return this.toSafeUserDetailed(user);
  }

  /** Remove o arquivo do avatar no Nextcloud sem lançar erro (exclusão de conta). */
  async deleteAvatarFileQuietly(userId: string, storedPath?: string | null): Promise<boolean> {
    try {
      await this.storage.deleteUserAvatarForUser(userId, storedPath);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[users] Falha ao remover avatar do usuário ${userId} no storage: ${message}`);
      return false;
    }
  }

  async getAccessContext(userId: string): Promise<UserAccessContext> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    const safe = await this.toSafeUserDetailed(user);
    const permissionKeys = await this.permissionsService.getUserPermissionKeys(userId);

    const accessRows = await this.partnerAccess.find({ where: { userId } });
    const store = loadStore();
    const byNetwork = new Map<
      string,
      { networkId: string; networkName: string; units: Array<{ unitId: string; unitName: string }> }
    >();

    for (const row of accessRows) {
      const unit = store.units.find((u) => u.id === row.unitId);
      const networkId = unit?.networkId ?? 'desconhecido';
      const network = store.networks.find((n) => n.id === networkId);
      const networkName = network?.name ?? 'Rede não encontrada';
      const entry = byNetwork.get(networkId) ?? { networkId, networkName, units: [] };
      entry.units.push({
        unitId: row.unitId,
        unitName: unit?.unitName?.trim() || unit?.neighborhood?.trim() || row.unitId,
      });
      byNetwork.set(networkId, entry);
    }

    const companyRows = await this.companyAccess.find({
      where: { userId },
      relations: ['company'],
      order: { createdAt: 'ASC' },
    });

    return {
      roles: safe.roles,
      roleLabels: safe.roleLabels,
      permissionKeys: [...permissionKeys].sort((a, b) => a.localeCompare(b, 'pt-BR')),
      userGroup:
        safe.userGroupId && safe.userGroupName
          ? { id: safe.userGroupId, name: safe.userGroupName }
          : null,
      association:
        safe.associationId && safe.associationName && safe.associationSlug
          ? { id: safe.associationId, name: safe.associationName, slug: safe.associationSlug }
          : null,
      partnerNetworks: [...byNetwork.values()].sort((a, b) =>
        a.networkName.localeCompare(b.networkName, 'pt-BR'),
      ),
      companies: companyRows
        .filter((row) => row.company)
        .map((row) => {
          const company = row.company;
          return {
            companyId: company.id,
            name: company.tradeName?.trim() || company.legalName,
            status: company.status,
            cnpj: company.cnpj ? formatCnpj(company.cnpj) : null,
          };
        }),
    };
  }

  async remove(id: string, currentUserId?: string): Promise<{ ok: true }> {
    if (currentUserId && currentUserId === id) {
      throw new BadRequestException('Você não pode remover seu próprio usuário.');
    }

    const user = await this.users.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    purgeHolderFromPartnerStore(user.name);
    await this.partnerAccess.delete({ userId: id });
    await this.users.remove(user);
    return { ok: true };
  }

  async removeMany(
    ids: string[],
    currentUserId?: string,
  ): Promise<{
    ok: true;
    removed: number;
    skipped: Array<{ id: string; reason: string }>;
  }> {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    let removed = 0;
    const skipped: Array<{ id: string; reason: string }> = [];

    for (const id of uniqueIds) {
      try {
        await this.remove(id, currentUserId);
        removed += 1;
      } catch (err) {
        skipped.push({
          id,
          reason: err instanceof Error ? err.message : 'Não foi possível remover o usuário.',
        });
      }
    }

    return { ok: true, removed, skipped };
  }
}
