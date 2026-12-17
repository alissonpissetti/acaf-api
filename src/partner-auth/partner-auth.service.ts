import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthOtpPurpose } from '../auth/auth-otp.entity';
import { AuthOtpService } from '../auth/auth-otp.service';
import { MailService } from '../mail/mail.service';
import { SmsService } from '../sms/sms.service';
import { HealthPartnerAccessService } from '../health-partner/health-partner-access.service';
import { isValidMobilePhone, normalizeMobilePhone } from '../users/person.utils';
import { UsersService } from '../users/users.service';
import type { User } from '../users/user.entity';

type PartnerSessionUser = {
  id: string;
  name: string;
  email: string;
  cpf: string | null;
  active: boolean;
  roles: string[];
  roleLabels: string[];
};

const OTP_REQUEST_MESSAGE =
  'Se o número estiver cadastrado, você receberá um código no celular em instantes.';

const PASSWORD_RESET_EMAIL_MSG =
  'Se o e-mail estiver cadastrado como parceiro, você receberá um código em instantes.';

@Injectable()
export class PartnerAuthService {
  constructor(
    private readonly users: UsersService,
    private readonly healthAccess: HealthPartnerAccessService,
    private readonly jwt: JwtService,
    private readonly otp: AuthOtpService,
    private readonly sms: SmsService,
    private readonly mail: MailService,
  ) {}

  private async findPartnerEligibleUser(login: string): Promise<User | null> {
    const user = await this.users.findByLogin(login.trim());
    if (!user?.active) return null;
    const access = await this.healthAccess.resolveAccess(user.id);
    const hasRole =
      access.health.roles.isProfessional ||
      access.health.roles.isClinicManager ||
      access.health.roles.isClinicStaff;
    if (!access.unitIds.length && !hasRole) return null;
    return user;
  }

  private async assertPortalAccess(userId: string) {
    const access = await this.healthAccess.resolveAccess(userId);
    const hasHealthRole =
      access.health.roles.isProfessional ||
      access.health.roles.isClinicManager ||
      access.health.roles.isClinicStaff;
    if (!access.unitIds.length && !hasHealthRole) {
      throw new UnauthorizedException('Usuário sem acesso ao portal parceiro.');
    }
    return access;
  }

  private async signSession(user: PartnerSessionUser, unitIds: string[], health?: unknown) {
    const payload = {
      sub: user.id,
      email: user.email,
      aud: 'partner',
    };
    const accessToken = await this.jwt.signAsync(payload);
    return { accessToken, user, unitIds, health };
  }

  /** Login programático pós-onboarding (mesmo payload do /login). */
  async issueTokensForUserId(userId: string) {
    const user = await this.users.findById(userId);
    if (!user?.active) {
      throw new UnauthorizedException('Usuário não encontrado.');
    }

    const access = await this.assertPortalAccess(user.id);

    const safe = this.users.toSafeUser(user);
    return this.signSession(
      {
        id: safe.id,
        name: safe.name,
        email: safe.email,
        cpf: safe.cpf,
        active: safe.active,
        roles: safe.roles,
        roleLabels: safe.roleLabels,
      },
      access.unitIds,
      access.health,
    );
  }

  async requestOtp(mobilePhone: string, purpose: AuthOtpPurpose) {
    const normalized = this.otp.normalizePhone(mobilePhone);
    const user = await this.users.findByMobilePhone(normalized);

    if (user?.active) {
      const access = await this.healthAccess.resolveAccess(user.id);
      const eligible =
        access.unitIds.length > 0 ||
        access.health.roles.isClinicManager ||
        access.health.roles.isClinicStaff ||
        access.health.roles.isProfessional;
      if (eligible) {
        const otpPurpose =
          purpose === AuthOtpPurpose.PASSWORD_RESET
            ? AuthOtpPurpose.PASSWORD_RESET
            : AuthOtpPurpose.PARTNER_LOGIN;
        const { code } = await this.otp.createOtp({
          mobilePhone: normalized,
          purpose: otpPurpose,
          userId: user.id,
        });
        await this.sms.sendPartnerAuthCode({
          to: normalized,
          code,
          purpose: purpose === AuthOtpPurpose.PASSWORD_RESET ? 'password_reset' : 'login',
        });
      }
    }

    return { ok: true, message: OTP_REQUEST_MESSAGE };
  }

  async requestLoginOtp(mobilePhone: string) {
    return this.requestOtp(mobilePhone, AuthOtpPurpose.PARTNER_LOGIN);
  }

  async requestPasswordReset(login: string, channel: 'sms' | 'email') {
    const trimmed = login.trim();
    if (!trimmed) {
      throw new BadRequestException('Informe e-mail ou celular cadastrado.');
    }
    if (channel !== 'sms' && channel !== 'email') {
      throw new BadRequestException('Canal inválido. Use sms ou email.');
    }

    const generic =
      channel === 'sms'
        ? { ok: true, message: OTP_REQUEST_MESSAGE }
        : { ok: true, message: PASSWORD_RESET_EMAIL_MSG };

    const user = await this.findPartnerEligibleUser(trimmed);

    if (!user) {
      return { ...generic, delivered: false };
    }

    if (channel === 'sms') {
      const loginDigits = normalizeMobilePhone(trimmed);
      const profileDigits = user.mobilePhone ? normalizeMobilePhone(user.mobilePhone) : '';
      const raw =
        user.mobilePhone && isValidMobilePhone(profileDigits)
          ? user.mobilePhone
          : isValidMobilePhone(loginDigits)
            ? loginDigits
            : null;
      if (!raw) {
        return {
          ...generic,
          delivered: false,
          hint: 'Não há celular válido neste cadastro. Tente recuperação por e-mail.',
        };
      }
      if (
        profileDigits &&
        isValidMobilePhone(loginDigits) &&
        loginDigits !== profileDigits
      ) {
        return {
          ...generic,
          delivered: false,
          hint: `O celular informado não coincide com o cadastro de ${user.email}. Use o número desta conta ou recupere por e-mail.`,
        };
      }
      const normalized = this.otp.normalizePhone(raw);
      const { code } = await this.otp.createOtp({
        mobilePhone: normalized,
        purpose: AuthOtpPurpose.PASSWORD_RESET,
        userId: user.id,
      });
      const smsResult = await this.sms.sendPartnerAuthCode({
        to: normalized,
        code,
        purpose: 'password_reset',
      });
      if (!smsResult.sent) {
        throw new BadRequestException(
          smsResult.reason ??
            'Não foi possível enviar o SMS agora. Tente recuperação por e-mail.',
        );
      }
      return { ...generic, delivered: true };
    }

    const email = user.email?.trim().toLowerCase();
    if (!email) {
      return {
        ...generic,
        delivered: false,
        hint: 'Esta conta não tem e-mail. Tente por SMS ou fale com o suporte.',
      };
    }

    const loginEmail = trimmed.includes('@') ? trimmed.trim().toLowerCase() : null;
    if (loginEmail && loginEmail !== email) {
      return {
        ...generic,
        delivered: false,
        hint: 'O e-mail informado não coincide com o cadastro. Use o e-mail da conta ou tente SMS.',
      };
    }

    const { code } = await this.otp.createEmailOtp({
      email,
      purpose: AuthOtpPurpose.PASSWORD_RESET,
      userId: user.id,
    });
    const mailResult = await this.mail.sendPartnerPasswordResetCode({ to: email, code });
    if (!mailResult.sent) {
      throw new BadRequestException(
        mailResult.reason ??
          'Não foi possível enviar o e-mail agora. Tente recuperação por SMS.',
      );
    }
    return { ...generic, delivered: true };
  }

  async resetPasswordWithOtp(input: {
    login: string;
    channel: 'sms' | 'email';
    code: string;
    newPassword: string;
  }) {
    const newPassword = input.newPassword ?? '';
    if (newPassword.length < 6) {
      throw new BadRequestException('Informe uma senha com ao menos 6 caracteres.');
    }

    const trimmed = input.login.trim();
    if (!trimmed) {
      throw new BadRequestException('Informe e-mail ou celular cadastrado.');
    }
    if (input.channel !== 'sms' && input.channel !== 'email') {
      throw new BadRequestException('Canal inválido.');
    }

    const user = await this.findPartnerEligibleUser(trimmed);
    if (!user) {
      throw new UnauthorizedException('Código inválido ou expirado.');
    }

    let userId: string | null = null;
    if (input.channel === 'sms') {
      const loginDigits = normalizeMobilePhone(trimmed);
      const profileDigits = user.mobilePhone ? normalizeMobilePhone(user.mobilePhone) : '';
      const raw =
        user.mobilePhone && isValidMobilePhone(profileDigits)
          ? user.mobilePhone
          : isValidMobilePhone(loginDigits)
            ? loginDigits
            : null;
      if (!raw) {
        throw new BadRequestException('Esta conta não tem celular para validação por SMS.');
      }
      const normalized = this.otp.normalizePhone(raw);
      const verified = await this.otp.verifyOtp({
        mobilePhone: normalized,
        purpose: AuthOtpPurpose.PASSWORD_RESET,
        code: input.code,
      });
      userId = verified.userId;
    } else {
      const email = user.email?.trim().toLowerCase();
      if (!email) {
        throw new BadRequestException('Esta conta não tem e-mail para validação.');
      }
      const verified = await this.otp.verifyEmailOtp({
        email,
        purpose: AuthOtpPurpose.PASSWORD_RESET,
        code: input.code,
      });
      userId = verified.userId;
    }

    if (!userId || userId !== user.id) {
      throw new UnauthorizedException('Código inválido ou expirado.');
    }

    await this.users.resetPasswordById(user.id, newPassword);

    return {
      ok: true,
      message: 'Senha alterada com sucesso. Faça login com a nova senha.',
    };
  }

  async loginWithOtp(mobilePhone: string, code: string) {
    const normalized = this.otp.normalizePhone(mobilePhone);
    const { userId } = await this.otp.verifyOtp({
      mobilePhone: normalized,
      purpose: AuthOtpPurpose.PARTNER_LOGIN,
      code,
    });

    if (!userId) {
      throw new UnauthorizedException('Código inválido ou expirado.');
    }

    const user = await this.users.findById(userId);
    if (!user?.active) {
      throw new UnauthorizedException('Código inválido ou expirado.');
    }

    const access = await this.assertPortalAccess(user.id);
    const safe = this.users.toSafeUser(user);
    return this.signSession(
      {
        id: safe.id,
        name: safe.name,
        email: safe.email,
        cpf: safe.cpf,
        active: safe.active,
        roles: safe.roles,
        roleLabels: safe.roleLabels,
      },
      access.unitIds,
      access.health,
    );
  }

  async login(login: string, password: string) {
    const trimmed = login.trim();
    if (!trimmed || !password) {
      throw new UnauthorizedException('Usuário ou senha inválidos.');
    }

    const user = await this.users.findByLogin(trimmed);
    if (!user?.active) {
      throw new UnauthorizedException('Usuário ou senha inválidos.');
    }

    const valid = await this.users.validatePassword(user, password);
    if (!valid) {
      throw new UnauthorizedException('Usuário ou senha inválidos.');
    }

    const access = await this.assertPortalAccess(user.id);
    const safe = this.users.toSafeUser(user);
    return this.signSession(
      {
        id: safe.id,
        name: safe.name,
        email: safe.email,
        cpf: safe.cpf,
        active: safe.active,
        roles: safe.roles,
        roleLabels: safe.roleLabels,
      },
      access.unitIds,
      access.health,
    );
  }

  async me(userId: string) {
    const user = await this.users.findById(userId);
    if (!user?.active) {
      throw new UnauthorizedException('Sessão inválida.');
    }

    const access = await this.healthAccess.resolveAccess(user.id);
    const safe = this.users.toSafeUser(user);
    return {
      user: {
        id: safe.id,
        name: safe.name,
        email: safe.email,
        cpf: safe.cpf,
        active: safe.active,
        roles: safe.roles,
        roleLabels: safe.roleLabels,
      },
      unitIds: access.unitIds,
      health: access.health,
    };
  }
}
