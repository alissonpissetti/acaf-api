import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { AsaasClient } from '../asaas/asaas.client';
import { AuthOtp } from '../auth/auth-otp.entity';
import { CompanyEmployee } from '../corporate/company-employee.entity';
import { AccountReceivable } from '../finance/account-receivable.entity';
import { Transaction } from '../finance/transaction.entity';
import { HealthAppointment } from '../health-calendar/health-appointment.entity';
import { MailService } from '../mail/mail.service';
import { Notification } from '../notifications/notification.entity';
import { loadStore, updateStore } from '../partner/store';
import { SupportTicketMessage } from '../support/support-ticket-message.entity';
import { SupportTicket } from '../support/support-ticket.entity';
import { User, UserRole, userHasRole } from '../users/user.entity';
import { UsersService } from '../users/users.service';
import {
  anonymizeUserInStoreDraft,
  anonymizedEmailForUser,
  anonymizedHolderLabel,
  buildAnonymizedUserPatch,
  connectSubscriptionIdsForUser,
  isDeletedAccount,
} from './member-account-deletion';

/** Papéis que dão acesso a portais internos: exclusão só pelo suporte. */
const PORTAL_ROLES: UserRole[] = [UserRole.ADMIN, UserRole.PARTNER, UserRole.CORPORATE];

export type MemberAccountDeletionResult = {
  ok: true;
  deletedAt: string;
  subscriptionsCancelled: number;
  message: string;
};

@Injectable()
export class MemberAccountDeletionService {
  private readonly logger = new Logger(MemberAccountDeletionService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly users: UsersService,
    private readonly asaas: AsaasClient,
    private readonly mail: MailService,
  ) {}

  /**
   * Exclusão de conta pelo próprio titular (Play Store, App Store 5.1.1(v), LGPD art. 16/18):
   * soft delete + anonimização imediata, preservando registros financeiros e operacionais.
   */
  async deleteOwnAccount(userId: string, input: { password?: string }): Promise<MemberAccountDeletionResult> {
    const user = await this.loadUserWithPassword(userId);
    if (!user || isDeletedAccount(user)) {
      throw new NotFoundException('Conta não encontrada ou já excluída.');
    }
    if (!user.active) {
      throw new UnauthorizedException('Sessão inválida.');
    }

    const portalRoles = (user.roles ?? []).filter((role) => PORTAL_ROLES.includes(role));
    if (portalRoles.length) {
      throw new ForbiddenException(
        'Esta conta também dá acesso a portais da Movly (empresa, parceiro ou admin). Para excluí-la, escreva para tecnologia@sejamovly.com.',
      );
    }
    if (!userHasRole(user, UserRole.MEMBER)) {
      throw new UnauthorizedException('Sessão inválida.');
    }

    const password = input.password ?? '';
    if (!password) {
      throw new BadRequestException('Informe sua senha para confirmar a exclusão.');
    }
    if (!user.passwordHash) {
      throw new BadRequestException(
        'Esta conta não tem senha cadastrada. Redefina a senha pelo app ou escreva para tecnologia@sejamovly.com.',
      );
    }
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Senha incorreta.');
    }

    // Dados originais capturados antes da anonimização (e-mail de confirmação e limpeza de OTPs).
    const original = {
      name: user.name,
      email: user.email,
      mobilePhone: user.mobilePhone,
      avatarStoragePath: user.avatarStoragePath,
    };

    // 1) Cancela recorrências no Asaas antes de alterar dados: se falhar, nada é alterado
    //    (evita conta excluída com cobrança ativa).
    const subscriptionIds = connectSubscriptionIdsForUser(loadStore(), user.id);
    const subscriptionsCancelled = await this.cancelSubscriptions(user.id, subscriptionIds);

    // 2) Banco relacional em transação.
    const now = new Date();
    const label = anonymizedHolderLabel(user.id);
    const anonEmail = anonymizedEmailForUser(user.id);
    const holderKeyChanges = anonymizeStorePreview(user.id);

    await this.dataSource.transaction(async (manager) => {
      await manager.update(User, { id: user.id }, buildAnonymizedUserPatch(user.id, now));

      await manager.delete(AuthOtp, { userId: user.id });
      if (original.email) {
        await manager.delete(AuthOtp, { email: original.email.trim().toLowerCase() });
      }
      if (original.mobilePhone) {
        await manager.delete(AuthOtp, { mobilePhone: original.mobilePhone });
      }
      await manager.delete(Notification, { userId: user.id });

      await manager.update(
        HealthAppointment,
        { patientUserId: user.id },
        { patientName: label, patientPhone: null, patientEmail: null, patientCpf: null },
      );

      await manager.update(
        SupportTicket,
        { requesterUserId: user.id },
        { requesterName: label, requesterEmail: anonEmail },
      );
      await manager.update(SupportTicketMessage, { authorUserId: user.id }, { authorName: label });

      await manager.update(AccountReceivable, { platformUserId: user.id }, { counterpartName: label });

      for (const change of holderKeyChanges) {
        await manager.update(
          AccountReceivable,
          { platformUserId: user.id, connectHolderKey: change.from },
          { connectHolderKey: change.to },
        );
        await manager.update(
          Transaction,
          { userId: user.id, connectHolderKey: change.from },
          { connectHolderKey: change.to },
        );
      }

      // Encerra vínculo com empresas sem apagar o histórico corporativo.
      await manager.update(
        CompanyEmployee,
        { userId: user.id, status: In(['pending', 'invited', 'active']) },
        { status: 'inactive' },
      );
    });

    // 3) Store do parceiro (JSON persistido à parte): anonimiza por userId.
    try {
      updateStore((draft) => {
        anonymizeUserInStoreDraft(draft, user.id);
      });
    } catch (err) {
      this.logger.error(
        'Exclusão de conta userId=' + user.id + ': falha ao anonimizar o store do parceiro: ' + errorMessage(err),
      );
    }

    // 4) Side effects externos (não bloqueiam a exclusão).
    if (original.avatarStoragePath) {
      await this.users.deleteAvatarFileQuietly(user.id, original.avatarStoragePath);
    }
    await this.sendConfirmationEmail(user.id, original.email, original.name);

    this.logger.log(
      'Conta de membro excluída (soft delete + anonimização) userId=' +
        user.id +
        ' assinaturasCanceladas=' +
        subscriptionsCancelled,
    );

    return {
      ok: true,
      deletedAt: now.toISOString(),
      subscriptionsCancelled,
      message:
        'Sua conta foi excluída. Seus dados pessoais foram apagados e os registros financeiros ficam anonimizados pelo prazo legal.',
    };
  }

  private async loadUserWithPassword(userId: string): Promise<User | null> {
    return this.dataSource
      .getRepository(User)
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.id = :id', { id: userId })
      .getOne();
  }

  private async cancelSubscriptions(userId: string, subscriptionIds: string[]): Promise<number> {
    if (!subscriptionIds.length) return 0;
    if (!this.asaas.isConfigured()) {
      this.logger.error(
        'Exclusão de conta userId=' + userId + ': Asaas não configurado; assinatura não pode ser cancelada.',
      );
      throw new ServiceUnavailableException(
        'Não foi possível cancelar sua assinatura agora. Tente novamente em alguns minutos ou escreva para tecnologia@sejamovly.com.',
      );
    }
    let cancelled = 0;
    for (const id of subscriptionIds) {
      try {
        if (await this.asaas.deleteSubscription(id)) cancelled += 1;
      } catch (err) {
        this.logger.error(
          'Exclusão de conta userId=' + userId + ': falha ao cancelar assinatura Asaas ' + id + ': ' + errorMessage(err),
        );
        throw new ServiceUnavailableException(
          'Não foi possível cancelar sua assinatura agora. Tente novamente em alguns minutos ou escreva para tecnologia@sejamovly.com.',
        );
      }
    }
    return cancelled;
  }

  private async sendConfirmationEmail(userId: string, email: string | null | undefined, name: string) {
    const to = email?.trim();
    if (!to || to.endsWith('@anon.invalid')) return;
    try {
      const result = await this.mail.sendMemberAccountDeletedConfirmation({ to, name });
      if (!result.sent) {
        this.logger.warn(
          'Exclusão de conta userId=' + userId + ': e-mail de confirmação não enviado (' + (result.reason ?? 'sem motivo') + ').',
        );
      }
    } catch (err) {
      this.logger.warn(
        'Exclusão de conta userId=' + userId + ': falha no e-mail de confirmação: ' + errorMessage(err),
      );
    }
  }
}

/** Calcula, sem persistir, quais holderKeys do titular serão renomeadas no store. */
function anonymizeStorePreview(userId: string) {
  const draft = structuredClone(loadStore());
  return anonymizeUserInStoreDraft(draft, userId).holderKeyChanges;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
