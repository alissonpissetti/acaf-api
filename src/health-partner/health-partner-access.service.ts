import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { loadStore } from '../partner/store';
import { networkMovlyVertical } from '../partner/movly-vertical';
import { PartnerAccessService } from '../platform-users/partner-access.service';
import { ClinicManagerAccess } from './clinic-manager-access.entity';
import { ClinicProfessionalLink } from './clinic-professional-link.entity';
import { HealthProfessional } from './health-professional.entity';
import type { ResolvedHealthPartnerAccess } from './health-partner.types';

@Injectable()
export class HealthPartnerAccessService {
  constructor(
    @InjectRepository(HealthProfessional)
    private readonly professionals: Repository<HealthProfessional>,
    @InjectRepository(ClinicProfessionalLink)
    private readonly links: Repository<ClinicProfessionalLink>,
    @InjectRepository(ClinicManagerAccess)
    private readonly clinicManagers: Repository<ClinicManagerAccess>,
    private readonly unitAccess: PartnerAccessService,
  ) {}

  async findProfessionalByUserId(userId: string): Promise<HealthProfessional | null> {
    return this.professionals.findOne({ where: { userId } });
  }

  async listManagerNetworkIds(userId: string): Promise<string[]> {
    const rows = await this.clinicManagers.find({
      where: { userId },
      select: ['networkId'],
    });
    return rows.map((r) => r.networkId);
  }

  async listActiveLinksForProfessional(professionalId: string): Promise<ClinicProfessionalLink[]> {
    return this.links.find({
      where: { professionalId, status: In(['active', 'pending']) },
      order: { createdAt: 'ASC' },
    });
  }

  private unitIdsForClinicManagerNetworks(networkIds: string[]): string[] {
    if (!networkIds.length) return [];
    const store = loadStore();
    const netSet = new Set(networkIds);
    return store.units
      .filter((u) => netSet.has(u.networkId))
      .filter((u) => {
        const network = store.networks.find((n) => n.id === u.networkId);
        return networkMovlyVertical(network) === 'health';
      })
      .map((u) => u.id);
  }

  async resolveAccess(userId: string): Promise<ResolvedHealthPartnerAccess> {
    const [unitIdsFromTable, professional, clinicManagerNetworkIds] = await Promise.all([
      this.unitAccess.listUnitIdsForUser(userId),
      this.findProfessionalByUserId(userId),
      this.listManagerNetworkIds(userId),
    ]);

    const activeLinks = professional
      ? await this.listActiveLinksForProfessional(professional.id)
      : [];

    const unitIdSet = new Set(unitIdsFromTable);

    for (const link of activeLinks) {
      if (link.status === 'active' || link.status === 'pending') {
        unitIdSet.add(link.unitId);
      }
    }

    if (professional?.soloUnitId) {
      unitIdSet.add(professional.soloUnitId);
    }

    const managerUnitIds = this.unitIdsForClinicManagerNetworks(clinicManagerNetworkIds);
    for (const id of managerUnitIds) {
      unitIdSet.add(id);
    }

    return {
      unitIds: [...unitIdSet],
      health: {
        professional,
        clinicManagerNetworkIds,
        activeLinks,
        roles: {
          isProfessional: Boolean(professional),
          isClinicManager: clinicManagerNetworkIds.length > 0,
        },
      },
    };
  }

  async hasAnyPartnerHealthAccess(userId: string): Promise<boolean> {
    const resolved = await this.resolveAccess(userId);
    if (resolved.unitIds.length > 0) return true;
    if (resolved.health.roles.isProfessional || resolved.health.roles.isClinicManager) {
      return true;
    }
    return false;
  }

  async isClinicManagerForNetwork(userId: string, networkId: string): Promise<boolean> {
    const row = await this.clinicManagers.findOne({ where: { userId, networkId } });
    return Boolean(row);
  }
}