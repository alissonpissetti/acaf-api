import { Body, Controller, Get, Param, Patch, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  AssociationPortalService,
  type AssociationAssociateUnitPatch,
} from './association-portal.service';
import { ProjectTasksService } from '../project-tasks/project-tasks.service';
import { AssociationPortalAccessLogService } from '../associations/association-portal-access-log.service';
import { UsersService } from '../users/users.service';

type AuthRequest = Request & { user: { userId: string } };

@ApiTags('Portal · Associação')
@ApiBearerAuth('admin-jwt')
@Controller('association-portal/:slug')
@UseGuards(JwtAuthGuard)
export class AssociationPortalController {
  constructor(
    private readonly portal: AssociationPortalService,
    private readonly projectTasks: ProjectTasksService,
    private readonly accessLog: AssociationPortalAccessLogService,
    private readonly users: UsersService,
  ) {}

  private async auditPortalView(
    req: AuthRequest,
    association: { id: string },
    eventLabel: string,
  ): Promise<void> {
    const user = await this.users.findById(req.user.userId);
    void this.accessLog.record({
      associationId: association.id,
      user,
      eventType: 'portal_view',
      eventLabel,
      req,
    });
  }

  @Get('summary')
  async summary(@Req() req: AuthRequest, @Param('slug') slug: string) {
    const association = await this.portal.assertPortalAccess(req.user.userId, slug);
    void this.auditPortalView(req, association, 'Painel inicial');
    return this.portal.getPortalSummary(slug);
  }

  /** Cronograma do projeto Movly (somente leitura para o portal da associação). */
  @Get('project-tasks')
  async listProjectTasks(@Req() req: AuthRequest, @Param('slug') slug: string) {
    const association = await this.portal.assertPortalAccess(req.user.userId, slug);
    void this.auditPortalView(req, association, 'Cronograma do projeto');
    return this.projectTasks.list();
  }

  @Get('units')
  async listUnits(@Req() req: AuthRequest, @Param('slug') slug: string) {
    const association = await this.portal.assertPortalAccess(req.user.userId, slug);
    void this.auditPortalView(req, association, 'Lista de parceiros');
    return this.portal.listAssociatePartnerUnits(slug);
  }

  @Get('units/:id')
  async getUnit(@Req() req: AuthRequest, @Param('slug') slug: string, @Param('id') id: string) {
    const association = await this.portal.assertPortalAccess(req.user.userId, slug);
    void this.auditPortalView(req, association, 'Detalhe do parceiro');
    return this.portal.getAssociatePartnerUnit(slug, id);
  }

  @Patch('units/:id')
  async patchUnit(
    @Req() req: AuthRequest,
    @Param('slug') slug: string,
    @Param('id') id: string,
    @Body() body: AssociationAssociateUnitPatch,
  ) {
    const association = await this.portal.assertPortalAccess(req.user.userId, slug);
    void this.auditPortalView(req, association, 'Edição cadastro parceiro');
    return this.portal.patchAssociatePartnerUnit(slug, id, body);
  }
}
