import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import type { User } from '../users/user.entity';
import {
  AssociationPortalAccessEventType,
  AssociationPortalAccessLog,
} from './association-portal-access-log.entity';
import { clientIpFromRequest, userAgentFromRequest } from './association-portal-access-log.http';

export type AssociationPortalAccessLogDto = {
  id: string;
  associationId: string;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  eventType: AssociationPortalAccessEventType;
  eventLabel: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
};

@Injectable()
export class AssociationPortalAccessLogService {
  private readonly logger = new Logger(AssociationPortalAccessLogService.name);

  constructor(
    @InjectRepository(AssociationPortalAccessLog)
    private readonly logs: Repository<AssociationPortalAccessLog>,
  ) {}

  private toDto(row: AssociationPortalAccessLog): AssociationPortalAccessLogDto {
    return {
      id: row.id,
      associationId: row.associationId,
      userId: row.userId,
      userName: row.userName,
      userEmail: row.userEmail,
      eventType: row.eventType,
      eventLabel: row.eventLabel,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async record(params: {
    associationId: string;
    user: Pick<User, 'id' | 'name' | 'email'> | null;
    userId?: string | null;
    eventType: AssociationPortalAccessEventType;
    eventLabel: string;
    req?: Request;
  }): Promise<void> {
    const userId = params.user?.id ?? params.userId ?? null;
    try {
      const row = this.logs.create({
        associationId: params.associationId,
        userId,
        userName: params.user?.name?.trim() || null,
        userEmail: params.user?.email?.trim().toLowerCase() || null,
        eventType: params.eventType,
        eventLabel: params.eventLabel.slice(0, 200),
        ipAddress: clientIpFromRequest(params.req),
        userAgent: userAgentFromRequest(params.req),
      });
      await this.logs.save(row);
    } catch (err) {
      this.logger.warn(
        `Falha ao gravar log portal associação: ${err instanceof Error ? err.message : 'erro'}`,
      );
    }
  }

  async recordLogin(
    user: User,
    associationId: string,
    method: 'password' | 'otp',
    req?: Request,
  ): Promise<void> {
    const label = method === 'otp' ? 'Login no portal (código SMS)' : 'Login no portal (senha)';
    await this.record({
      associationId,
      user,
      eventType: 'login',
      eventLabel: label,
      req,
    });
  }

  async listForAssociation(
    associationId: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<{ total: number; rows: AssociationPortalAccessLogDto[] }> {
    const limit = Math.min(100, Math.max(1, options.limit ?? 50));
    const offset = Math.max(0, options.offset ?? 0);
    const [rows, total] = await this.logs.findAndCount({
      where: { associationId },
      order: { createdAt: 'DESC' },
      take: limit,
      skip: offset,
    });
    return { total, rows: rows.map((row) => this.toDto(row)) };
  }
}