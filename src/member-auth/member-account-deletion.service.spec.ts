import { ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { MemberAccountDeletionService } from './member-account-deletion.service';
import { MemberJwtStrategy } from './member-jwt.strategy';
import { User, UserRole } from '../users/user.entity';
import { AuthOtp } from '../auth/auth-otp.entity';
import { Notification } from '../notifications/notification.entity';
import { HealthAppointment } from '../health-calendar/health-appointment.entity';
import { SupportTicket } from '../support/support-ticket.entity';
import { CompanyEmployee } from '../corporate/company-employee.entity';
import { AccountReceivable } from '../finance/account-receivable.entity';
import { Transaction } from '../finance/transaction.entity';
import type { ApiStore } from '../partner/types';

let storeState: ApiStore;
jest.mock('../partner/store', () => ({
  loadStore: () => storeState,
  updateStore: (mutator: (draft: ApiStore) => void) => {
    const draft = structuredClone(storeState);
    mutator(draft);
    storeState = draft;
    return draft;
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createEmptyStore } = require('../partner/store-normalize');

const USER_ID = '0f1e2d3c-4b5a-6978-8877-665544332211';

async function buildUser(partial: Partial<User> = {}): Promise<User> {
  return {
    id: USER_ID,
    name: 'Maria Silva',
    email: 'maria@example.com',
    cpf: '12345678901',
    mobilePhone: '11999998888',
    passwordHash: await bcrypt.hash('segredo123', 4),
    roles: [UserRole.MEMBER],
    active: true,
    deletedAt: null,
    avatarUrl: 'https://cdn/avatar.jpg',
    avatarStoragePath: 'acaf/user-avatars/x.jpg',
    avatarColor: '#fff',
    ...partial,
  } as User;
}

function setup(user: User | null, opts: { asaasConfigured?: boolean; asaasFails?: boolean } = {}) {
  const calls: Array<{ op: string; entity: unknown; where: unknown; patch?: unknown }> = [];
  const manager = {
    update: jest.fn(async (entity: unknown, where: unknown, patch: unknown) => {
      calls.push({ op: 'update', entity, where, patch });
    }),
    delete: jest.fn(async (entity: unknown, where: unknown) => {
      calls.push({ op: 'delete', entity, where });
    }),
  };
  const qb = {
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    getOne: jest.fn(async () => user),
  };
  const dataSource = {
    getRepository: jest.fn(() => ({ createQueryBuilder: () => qb })),
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<void>) => fn(manager)),
  };
  const users = { deleteAvatarFileQuietly: jest.fn(async () => true) };
  const asaas = {
    isConfigured: jest.fn(() => opts.asaasConfigured ?? true),
    deleteSubscription: jest.fn(async () => {
      if (opts.asaasFails) throw new Error('Asaas fora do ar');
      return true;
    }),
  };
  const mail = { sendMemberAccountDeletedConfirmation: jest.fn(async () => ({ sent: true })) };
  const service = new MemberAccountDeletionService(
    dataSource as never,
    users as never,
    asaas as never,
    mail as never,
  );
  return { service, calls, dataSource, users, asaas, mail };
}

function seedStore() {
  storeState = createEmptyStore();
  storeState.connectMembers = [
    {
      holderKey: 'maria silva',
      holderName: 'Maria Silva',
      connectPlanId: 'connect-start',
      active: true,
      since: '2026-01-01',
      primaryUnitId: 'unit-1',
      primaryUnitName: 'A1',
      primaryChosenAt: null,
      primaryFirstCheckInAt: null,
      primaryCheckInsSinceFirst: 1,
      userId: USER_ID,
      holderCpf: '12345678901',
      holderEmail: 'maria@example.com',
      asaasSubscriptionId: 'sub_123',
      savedPaymentMethods: [
        { id: 'c', brand: 'visa', lastFour: '4242', holderName: 'MARIA', expiryMonth: '1', expiryYear: '2030', isDefault: true, addedAt: 'x', asaasToken: 'tok_secret' },
      ],
    },
  ];
  storeState.checkInLog = [
    { id: 'c1', unitId: 'unit-1', code: 'X', type: 'connect_member', holderName: 'Maria Silva', validatedAt: '2026-12-01' },
  ];
  storeState.payoutReleases = [{ id: 'r1', holderName: 'Maria Silva' } as never];
}

describe('MemberAccountDeletionService', () => {
  beforeEach(() => seedStore());

  it('exclui com senha correta: anonimiza, cancela assinatura, limpa OTP/notificações e preserva histórico', async () => {
    const user = await buildUser();
    const { service, calls, asaas, mail, users } = setup(user);

    const result = await service.deleteOwnAccount(USER_ID, { password: 'segredo123' });

    expect(result.ok).toBe(true);
    expect(result.subscriptionsCancelled).toBe(1);
    expect(asaas.deleteSubscription).toHaveBeenCalledWith('sub_123');

    const userUpdate = calls.find((c) => c.op === 'update' && c.entity === User)!;
    expect(userUpdate.where).toEqual({ id: USER_ID });
    expect(userUpdate.patch).toMatchObject({
      active: false,
      name: 'Usuário excluído',
      email: 'deleted+' + USER_ID + '@anon.invalid',
      cpf: null,
      mobilePhone: null,
      passwordHash: null,
      avatarUrl: null,
      avatarStoragePath: null,
      avatarColor: null,
    });
    expect((userUpdate.patch as { deletedAt: Date }).deletedAt).toBeInstanceOf(Date);

    expect(calls).toEqual(
      expect.arrayContaining([
        { op: 'delete', entity: AuthOtp, where: { userId: USER_ID } },
        { op: 'delete', entity: AuthOtp, where: { email: 'maria@example.com' } },
        { op: 'delete', entity: AuthOtp, where: { mobilePhone: '11999998888' } },
        { op: 'delete', entity: Notification, where: { userId: USER_ID } },
      ]),
    );
    const health = calls.find((c) => c.entity === HealthAppointment)!;
    expect(health.where).toEqual({ patientUserId: USER_ID });
    expect(health.patch).toEqual({
      patientName: 'Usuário excluído #0f1e2d3c',
      patientPhone: null,
      patientEmail: null,
      patientCpf: null,
    });
    const ticket = calls.find((c) => c.entity === SupportTicket)!;
    expect(ticket.patch).toEqual({
      requesterName: 'Usuário excluído #0f1e2d3c',
      requesterEmail: 'deleted+' + USER_ID + '@anon.invalid',
    });
    const employee = calls.find((c) => c.entity === CompanyEmployee)!;
    expect(employee.patch).toEqual({ status: 'inactive' });
    expect(calls.some((c) => c.entity === AccountReceivable && (c.patch as Record<string, unknown>).connectHolderKey)).toBe(true);
    expect(calls.some((c) => c.entity === Transaction)).toBe(true);
    // Nenhum hard delete de registros financeiros.
    expect(calls.filter((c) => c.op === 'delete').every((c) => c.entity === AuthOtp || c.entity === Notification)).toBe(true);

    const m = storeState.connectMembers![0];
    expect(m.holderName).toBe('Usuário excluído #0f1e2d3c');
    expect(m.holderCpf).toBeUndefined();
    expect(m.savedPaymentMethods).toEqual([]);
    expect(storeState.checkInLog).toHaveLength(1);
    expect(storeState.payoutReleases).toHaveLength(1);

    // E-mail enviado ao endereço ORIGINAL (capturado antes da anonimização).
    expect(mail.sendMemberAccountDeletedConfirmation).toHaveBeenCalledWith({ to: 'maria@example.com', name: 'Maria Silva' });
    expect(users.deleteAvatarFileQuietly).toHaveBeenCalledWith(USER_ID, 'acaf/user-avatars/x.jpg');
  });

  it('rejeita senha incorreta sem alterar nada', async () => {
    const { service, dataSource, asaas } = setup(await buildUser());
    await expect(service.deleteOwnAccount(USER_ID, { password: 'errada' })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(asaas.deleteSubscription).not.toHaveBeenCalled();
  });

  it('exige senha', async () => {
    const { service } = setup(await buildUser());
    await expect(service.deleteOwnAccount(USER_ID, {})).rejects.toThrow('Informe sua senha');
  });

  it('bloqueia contas com acesso a portais internos', async () => {
    const { service } = setup(await buildUser({ roles: [UserRole.MEMBER, UserRole.PARTNER] }));
    await expect(service.deleteOwnAccount(USER_ID, { password: 'segredo123' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('não exclui se o cancelamento da assinatura no Asaas falhar', async () => {
    const { service, dataSource } = setup(await buildUser(), { asaasFails: true });
    await expect(service.deleteOwnAccount(USER_ID, { password: 'segredo123' })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(storeState.connectMembers![0].holderCpf).toBe('12345678901');
  });

  it('não falha a exclusão se o e-mail de confirmação falhar', async () => {
    const { service, mail } = setup(await buildUser());
    mail.sendMemberAccountDeletedConfirmation.mockRejectedValueOnce(new Error('SMTP off'));
    await expect(service.deleteOwnAccount(USER_ID, { password: 'segredo123' })).resolves.toMatchObject({ ok: true });
  });

  it('recusa conta já excluída', async () => {
    const { service } = setup(await buildUser({ deletedAt: new Date(), active: false }));
    await expect(service.deleteOwnAccount(USER_ID, { password: 'segredo123' })).rejects.toThrow('já excluída');
  });
});

describe('MemberJwtStrategy · conta excluída', () => {
  function strategyFor(user: Partial<User> | null) {
    const config = { getOrThrow: () => 'test-secret' };
    const users = { findById: jest.fn(async () => user) };
    return new MemberJwtStrategy(config as never, users as never);
  }

  it('bloqueia JWT de conta com deleted_at', async () => {
    const strategy = strategyFor({ id: USER_ID, active: true, deletedAt: new Date(), roles: [UserRole.MEMBER] });
    await expect(strategy.validate({ sub: USER_ID, email: 'x', aud: 'member' })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('bloqueia JWT de conta inativa', async () => {
    const strategy = strategyFor({ id: USER_ID, active: false, deletedAt: null, roles: [UserRole.MEMBER] });
    await expect(strategy.validate({ sub: USER_ID, email: 'x', aud: 'member' })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('aceita conta ativa', async () => {
    const strategy = strategyFor({ id: USER_ID, active: true, deletedAt: null, roles: [UserRole.MEMBER], email: 'a@b.c', name: 'A B' });
    await expect(strategy.validate({ sub: USER_ID, email: 'x', aud: 'member' })).resolves.toMatchObject({ userId: USER_ID });
  });
});
