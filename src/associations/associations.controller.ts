import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../access-control/permissions.guard';
import { RequirePermissions } from '../access-control/require-permissions.decorator';
import { AssociationsService } from './associations.service';
import { AssociationMemberConsultSyncService } from './association-member-consult-sync.service';
import { AssociationPortalAccessLogService } from './association-portal-access-log.service';

@ApiTags('Admin · Associações')
@ApiBearerAuth('admin-jwt')
@Controller('admin/associations')
@UseGuards(JwtAuthGuard)
export class AssociationsController {
  constructor(
    private readonly associations: AssociationsService,
    private readonly memberConsultSync: AssociationMemberConsultSyncService,
    private readonly portalAccessLog: AssociationPortalAccessLogService,
  ) {}

  @Get()
  @UseGuards(PermissionsGuard)
  @RequirePermissions('sistema.associacoes')
  list() {
    return this.associations.listAdmin();
  }

  @Post()
  @UseGuards(PermissionsGuard)
  @RequirePermissions('sistema.associacoes.manage')
  create(
    @Body()
    body: {
      slug: string;
      name: string;
      description?: string;
      portalPublicUrl?: string;
      sortOrder?: number;
      active?: boolean;
    },
  ) {
    return this.associations.create(body);
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('sistema.associacoes.manage')
  update(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      description?: string | null;
      portalPublicUrl?: string | null;
      sortOrder?: number;
      active?: boolean;
      memberConsultApiBaseUrl?: string | null;
      memberConsultApiKey?: string | null;
      memberConsultAutoSyncEnabled?: boolean;
    },
  ) {
    return this.associations.update(id, body);
  }

  @Get(':id/portal-access-logs')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('sistema.associacoes')
  listPortalAccessLogs(
    @Param('id') id: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.portalAccessLog.listForAssociation(id, {
      limit: limit != null ? Number(limit) : undefined,
      offset: offset != null ? Number(offset) : undefined,
    });
  }

  @Post(':id/member-consult/test')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('sistema.associacoes.manage')
  testMemberConsult(@Param('id') id: string, @Body() body: { cnpj: string }) {
    return this.memberConsultSync.testConnection(id, body.cnpj);
  }

  @Post(':id/member-consult/sync')
  @UseGuards(PermissionsGuard)
  @RequirePermissions('sistema.associacoes.manage')
  syncMemberConsult(
    @Param('id') id: string,
    @Body()
    body: {
      dryRun?: boolean;
      cnpjs?: string[];
      createMissing?: boolean;
      deactivateNotFound?: boolean;
      catalogCompare?: boolean;
      listStatus?: boolean;
      listDesde?: string;
    },
  ) {
    return this.memberConsultSync.sync(id, {
      dryRun: body.dryRun !== false,
      cnpjs: body.cnpjs,
      createMissing: body.createMissing === true,
      deactivateNotFound: body.deactivateNotFound === true,
      catalogCompare: body.catalogCompare === true,
      listStatus: body.listStatus,
      listDesde: body.listDesde,
    });
  }
}
