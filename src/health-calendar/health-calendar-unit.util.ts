import { loadStore } from '../partner/store';
import { networkMovlyVertical } from '../partner/movly-vertical';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { ClinicProfessionalLink } from '../health-partner/clinic-professional-link.entity';
import { HealthProfessional } from '../health-partner/health-professional.entity';
import { HealthPartnerAccessService } from '../health-partner/health-partner-access.service';

@Injectable()
export class HealthCalendarUnitResolver {
  constructor(
    @InjectRepository(ClinicProfessionalLink)
    private readonly links: Repository<ClinicProfessionalLink>,
    @InjectRepository(HealthProfessional)
    private readonly professionals: Repository<HealthProfessional>,
    private readonly healthAccess: HealthPartnerAccessService,
  ) {}

  assertHealthUnit(unitId: string) {
    const store = loadStore();
    const unit = store.units.find((u) => u.id === unitId);
    if (!unit) return null;
    const network = store.networks.find((n) => n.id === unit.networkId);
    if (!network || networkMovlyVertical(network) !== 'health') return null;
    return { unit, network };
  }

  /** Profissionais ativos vinculados à unidade (todos). */
  async resolveProfessionalUserIdsForUnit(unitId: string): Promise<string[]> {
    const links = await this.links.find({
      where: { unitId, visibleInApp: true },
      order: { createdAt: 'ASC' },
    });
    const ids: string[] = [];
    for (const link of links) {
      const pro = await this.professionals.findOne({ where: { id: link.professionalId } });
      if (pro?.userId && !ids.includes(pro.userId)) ids.push(pro.userId);
    }
    const bySolo = await this.professionals.findOne({ where: { soloUnitId: unitId } });
    if (bySolo?.userId && !ids.includes(bySolo.userId)) ids.push(bySolo.userId);
    return ids;
  }

  /** Compat: um profissional “principal” (mais antigo na unidade, não o último cadastrado). */
  async resolveProfessionalUserIdForUnit(unitId: string): Promise<string | null> {
    const ids = await this.resolveProfessionalUserIdsForUnit(unitId);
    return ids[0] ?? null;
  }

  /** Unidades de saúde onde este usuário atua ou tem acesso (agenda exportada para o Google dele). */
  async resolveUnitIdsForCalendarUser(userId: string): Promise<string[]> {
    const set = new Set<string>();
    const pro = await this.professionals.findOne({ where: { userId } });
    if (pro?.soloUnitId && this.assertHealthUnit(pro.soloUnitId)) {
      set.add(pro.soloUnitId);
    }
    if (pro) {
      const links = await this.links.find({
        where: { professionalId: pro.id, status: 'active' },
      });
      for (const link of links) {
        if (this.assertHealthUnit(link.unitId)) set.add(link.unitId);
      }
    }
    const access = await this.healthAccess.resolveAccess(userId);
    for (const unitId of access.unitIds) {
      if (this.assertHealthUnit(unitId)) set.add(unitId);
    }
    return [...set];
  }
}