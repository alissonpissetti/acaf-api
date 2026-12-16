import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { GymUnit, NetworkSocialContacts } from './types';
import type { CompanyStatus } from '../corporate/company.entity';
import type { UnitWeeklySchedule } from './weeklySchedule';
import { AdminService } from './admin.service';
import { AcafAssociatesImportService } from './acaf-associates-import.service';
import { HealthConsultationSaleBackfillService } from './health-consultation-sale-backfill.service';
import { PartnerOnboardingService } from '../partner-auth/partner-onboarding.service';
import {
  PARTNER_INVITE_KIND_ONBOARDING,
  PARTNER_INVITE_KIND_TEAM,
} from '../partner-auth/partner-invite-kind';

type AuthRequest = Request & { user: { userId: string } };

@ApiTags('Admin · API')
@ApiBearerAuth('admin-jwt')
@Controller('admin')
@UseGuards(JwtAuthGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly acafAssociatesImport: AcafAssociatesImportService,
    private readonly partnerOnboarding: PartnerOnboardingService,
    private readonly healthConsultationSaleBackfill: HealthConsultationSaleBackfillService,
  ) {}

  @Get('overview')
  overview() {
    return this.admin.getOverview();
  }

  @Get('partners/vertical-kpis')
  partnersVerticalKpis() {
    return this.admin.getPartnersVerticalKpis();
  }

  @Get('associations/:id/users')
  listAssociationPortalUsers(@Param('id') id: string) {
    return this.admin.listAssociationPortalUsers(id);
  }

  @Get('networks')
  networks() {
    return this.admin.listNetworks();
  }

  @Post('networks')
  createNetwork(
    @Req() req: AuthRequest,
    @Body()
    body: {
      name: string;
      social?: Partial<NetworkSocialContacts>;
      movlyVertical?: 'fitness' | 'health';
    },
  ) {
    return this.admin.createNetwork(
      body.name,
      body.social,
      req.user.userId,
      body.movlyVertical,
    );
  }

  @Patch('networks/:id')
  updateNetwork(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      movlyVertical?: 'fitness' | 'health';
      logoUrl?: string | null;
      social?: Partial<NetworkSocialContacts>;
      connectFeePercentOverride?: number | null;
      dailyFeePercentOverride?: number | null;
      partnerContactEmail?: string | null;
      partnerContactName?: string | null;
      partnerContactPhone?: string | null;
      partnerContacts?: unknown;
    },
  ) {
    return this.admin.updateNetwork(id, body);
  }

  @Delete('networks/:id')
  deleteNetwork(@Param('id') id: string) {
    return this.admin.deleteNetwork(id);
  }

  @Post('networks/merge')
  mergeNetworks(
    @Body()
    body: {
      keeperNetworkId: string;
      mergeNetworkIds: string[];
    },
  ) {
    return this.admin.mergeNetworks(body.keeperNetworkId, body.mergeNetworkIds);
  }

  /** Cada unidade listada ganha uma rede própria (nome = unidade); copia logo/links da rede atual. */
  @Post('networks/:id/detach-units')
  detachUnits(
    @Param('id') id: string,
    @Body() body: { unitIds: string[] },
  ) {
    return this.admin.detachUnitsToOwnNetworks(id, body.unitIds ?? []);
  }

  /** Remove em lote redes `net_acaf_*` incl. agrupadores `net_acaf_grp_*` (importação ACAF). */
  @Post('networks/purge-acaf-import')
  purgeAcafImportedNetworks() {
    return this.admin.deleteAllAcafImportedNetworks();
  }

  /** Link aberto (onboarding ou equipe). Sem limite diário — o teto de 1/dia vale só para e-mail. */
  @Post('networks/:id/partner-onboarding-invite')
  createPartnerOnboardingInvite(
    @Req() req: AuthRequest,
    @Param('id') networkId: string,
    @Body() body: { kind?: 'onboarding' | 'team' },
  ) {
    const kind =
      body?.kind === 'team' ? PARTNER_INVITE_KIND_TEAM : PARTNER_INVITE_KIND_ONBOARDING;
    return this.partnerOnboarding.getOrCreateAdminPersistedInvite(networkId, req.user.userId, kind);
  }

  @Post('networks/:id/partner-onboarding-invite-email')
  sendPartnerOnboardingInviteEmail(
    @Req() req: AuthRequest,
    @Param('id') networkId: string,
    @Body() body?: { forceResend?: boolean },
  ) {
    return this.partnerOnboarding.sendOnboardingInviteEmail(networkId, req.user.userId, {
      forceResend: body?.forceResend === true,
    });
  }

  @Post('associates/import')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  importAcafAssociates(
    @Req() req: AuthRequest,
    @UploadedFile() file: Express.Multer.File,
    @Query('syncMissing') syncMissing?: string,
    @Query('updateExisting') updateExisting?: string,
    @Query('associationSlug') associationSlug?: string,
  ) {
    if (!file) {
      throw new BadRequestException('Envie o arquivo Excel (.xlsx).');
    }
    const name = file.originalname?.toLowerCase() ?? '';
    if (!name.endsWith('.xlsx') && !name.endsWith('.xls')) {
      throw new BadRequestException('Use um arquivo Excel (.xlsx).');
    }
    return this.acafAssociatesImport.importSpreadsheet(
      file,
      {
        associationSlug: associationSlug?.trim() || 'acaf',
        syncMissing: syncMissing === '1' || syncMissing === 'true',
        updateExisting: updateExisting === '1' || updateExisting === 'true',
      },
      req.user.userId,
    );
  }

  @Post('networks/:id/logo')
  @UseInterceptors(
    FileInterceptor('logo', {
      limits: { fileSize: 2 * 1024 * 1024 },
    }),
  )
  uploadNetworkLogo(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('Envie o arquivo da logo.');
    }
    return this.admin.uploadNetworkLogo(id, file);
  }

  @Get('units')
  async units(@Query('networkId') networkId?: string) {
    return this.admin.enrichAdminUnits(this.admin.listUnits(networkId));
  }

  @Post('units')
  createUnit(
    @Body()
    body: {
      networkId: string;
      unitName: string;
      zip?: string;
      address?: string;
      number?: string;
      complement?: string;
      neighborhood: string;
      city: string;
      state?: string;
      openHours?: string;
      weeklySchedule?: UnitWeeklySchedule;
      description?: string;
    },
  ) {
    return this.admin.createUnit(body);
  }

  @Patch('units/:id')
  updateUnit(@Param('id') id: string, @Body() patch: Partial<GymUnit>) {
    return this.admin.updateUnit(id, patch);
  }

  @Get('units/:id/check-ins')
  listUnitCheckIns(@Param('id') id: string, @Query('today') today?: string) {
    const todayOnly = today !== '0' && today !== 'false';
    return this.admin.listUnitCheckIns(id, todayOnly);
  }

  @Get('units/:id/primary-members')
  listUnitPrimaryMembers(@Param('id') id: string) {
    return this.admin.listUnitPrimaryMembers(id);
  }

  @Delete('units/:unitId/check-ins/:entryId')
  cancelUnitCheckIn(@Param('unitId') unitId: string, @Param('entryId') entryId: string) {
    return this.admin.cancelUnitCheckIn(unitId, entryId);
  }

  @Delete('units/:id')
  deleteUnit(@Param('id') id: string) {
    return this.admin.deleteUnit(id);
  }

  @Post('units/:id/photos/hero')
  @UseInterceptors(
    FileInterceptor('photo', {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  uploadUnitHeroPhoto(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('Envie o arquivo da foto de capa.');
    }
    return this.admin.uploadUnitHeroPhoto(id, file);
  }

  @Post('units/:id/photos/gallery')
  @UseInterceptors(
    FilesInterceptor('photos', 8, {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  uploadUnitGalleryPhotos(
    @Param('id') id: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    if (!files?.length) {
      throw new BadRequestException('Envie ao menos uma foto para a galeria.');
    }
    return this.admin.uploadUnitGalleryPhotos(id, files);
  }

  @Delete('units/:id/photos/hero')
  removeUnitHeroPhoto(@Param('id') id: string) {
    return this.admin.removeUnitHeroPhoto(id);
  }

  @Patch('units/:id/photos/hero')
  setUnitHeroFromGallery(
    @Param('id') id: string,
    @Body() body: { galleryIndex: number },
  ) {
    if (body.galleryIndex == null || Number.isNaN(Number(body.galleryIndex))) {
      throw new BadRequestException('Informe o índice da foto na galeria.');
    }
    return this.admin.setUnitHeroFromGallery(id, body.galleryIndex);
  }

  @Delete('units/:id/photos/gallery/:index')
  removeUnitGalleryPhoto(@Param('id') id: string, @Param('index') index: string) {
    const parsed = Number.parseInt(index, 10);
    if (Number.isNaN(parsed)) {
      throw new BadRequestException('Índice da foto inválido.');
    }
    return this.admin.removeUnitGalleryPhoto(id, parsed);
  }

  @Get('users/search')
  searchUsers(@Query('q') q: string) {
    return this.admin.searchUsers(q ?? '');
  }

  @Get('platform-users/search')
  searchPlatformUsers(@Query('q') q: string) {
    return this.admin.searchUsers(q ?? '');
  }

  @Post('platform-users')
  createPlatformUser(
    @Body()
    body: {
      name: string;
      email: string;
      cpf: string;
      password: string;
    },
  ) {
    return this.admin.createPlatformUser(body);
  }

  @Get('units/:id/partner-users')
  listUnitPartnerUsers(@Param('id') id: string) {
    return this.admin.listUnitPartnerUsers(id);
  }

  @Post('units/:id/partner-users')
  addUnitPartnerUser(
    @Param('id') id: string,
    @Body()
    body: {
      userId?: string;
      name?: string;
      email?: string;
      cpf?: string;
      password?: string;
    },
  ) {
    return this.admin.addUnitPartnerUser(id, body);
  }

  @Delete('units/:id/partner-users/:userId')
  removeUnitPartnerUser(@Param('id') id: string, @Param('userId') userId: string) {
    return this.admin.removeUnitPartnerUser(id, userId);
  }

  @Get('companies')
  listCompanies(@Query('status') status?: CompanyStatus) {
    return this.admin.listCompanies(status);
  }

  @Post('companies')
  createCompany(
    @Req() req: AuthRequest,
    @Body()
    body: {
      legalName: string;
      tradeName?: string;
      cnpj?: string;
      email?: string;
      phone?: string;
    },
  ) {
    return this.admin.createCompany(body, req.user.userId);
  }

  @Get('companies/:id')
  getCompany(@Param('id') id: string) {
    return this.admin.getCompany(id);
  }

  @Patch('companies/:id')
  updateCompany(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: { status?: CompanyStatus },
  ) {
    if (!body.status) {
      throw new BadRequestException('Informe o status.');
    }
    return this.admin.updateCompanyStatus(id, body.status, req.user.userId);
  }

  @Patch('companies/:id/benefit-subsidy-bounds')
  patchCompanyBenefitBounds(
    @Param('id') id: string,
    @Body() body: { benefitSubsidyMin?: number | null; benefitSubsidyMax?: number | null },
  ) {
    return this.admin.patchCompanyBenefitBounds(id, body);
  }

  @Post('companies/:id/manager-onboarding-invite')
  createCompanyManagerOnboardingInvite(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.admin.createCompanyManagerOnboardingInvite(id, req.user.userId);
  }

  @Post('companies/:id/manager-onboarding-invite-email')
  sendCompanyManagerOnboardingInviteEmail(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body?: { forceResend?: boolean; to?: string },
  ) {
    return this.admin.sendCompanyManagerOnboardingInviteEmail(id, req.user.userId, body);
  }

  @Post('companies/:id/access')
  addCompanyManager(
    @Param('id') id: string,
    @Body() body: { userId: string },
  ) {
    if (!body.userId) throw new BadRequestException('Informe userId.');
    return this.admin.addCompanyManager(id, body.userId);
  }

  @Delete('companies/:id/access/:userId')
  removeCompanyManager(@Param('id') id: string, @Param('userId') userId: string) {
    return this.admin.removeCompanyManager(id, userId);
  }

  @Delete('companies/:id')
  deleteCompany(@Param('id') id: string) {
    return this.admin.deleteCompany(id);
  }

  @Post('companies/:id/force-delete')
  @ApiOperation({
    summary:
      'Exclusão forçada: remove faturas pagas/em aberto, contas no financeiro e histórico, depois apaga a empresa',
  })
  forceDeleteCompany(@Param('id') id: string) {
    return this.admin.forceDeleteCompany(id);
  }

  @Delete('companies/:companyId/employees/:employeeId')
  removeCompanyEmployee(
    @Param('companyId') companyId: string,
    @Param('employeeId') employeeId: string,
  ) {
    return this.admin.removeCompanyEmployee(companyId, employeeId);
  }

  @Post('companies/:companyId/employees/:employeeId/force-remove')
  @ApiOperation({
    summary:
      'Remove colaborador da empresa e limpa uso no app (connect, check-ins, diárias) — operação de força',
  })
  forceRemoveCompanyEmployee(
    @Param('companyId') companyId: string,
    @Param('employeeId') employeeId: string,
  ) {
    return this.admin.forceRemoveCompanyEmployee(companyId, employeeId);
  }

  @Patch('companies/:companyId/employees/:employeeId')
  patchCompanyEmployee(
    @Param('companyId') companyId: string,
    @Param('employeeId') employeeId: string,
    @Body() body: { cpf?: string | null },
  ) {
    return this.admin.patchCompanyEmployee(companyId, employeeId, body);
  }

  @Get('companies/:companyId/employees/:employeeId/profile')
  getCompanyEmployeeProfile(
    @Param('companyId') companyId: string,
    @Param('employeeId') employeeId: string,
  ) {
    return this.admin.getCompanyEmployeeProfile(companyId, employeeId);
  }

  @Get('companies/:id/usage-overview')
  getCompanyUsageOverview(@Param('id') id: string) {
    return this.admin.getCompanyUsageOverview(id);
  }

  /** Extrato mensal corporativo — apenas meses já encerrados (histórico de fatura + uso). */
  @Get('companies/:id/monthly-statements')
  listCompanyMonthlyStatements(@Param('id') id: string) {
    return this.admin.listCompanyMonthlyStatements(id);
  }

  @Get('companies/:id/monthly-statements/:monthKey')
  getCompanyMonthlyStatement(
    @Param('id') id: string,
    @Param('monthKey') monthKey: string,
  ) {
    return this.admin.getCompanyMonthlyStatement(id, monthKey);
  }

  @Get('companies/:id/monthly-statements/:monthKey/employees/:employeeId/check-ins')
  getCompanyMonthlyStatementEmployeeCheckIns(
    @Param('id') id: string,
    @Param('monthKey') monthKey: string,
    @Param('employeeId') employeeId: string,
  ) {
    return this.admin.getCompanyMonthlyStatementEmployeeCheckIns(id, monthKey, employeeId);
  }

  /** Gera ou reutiliza link público de pagamento no portal corporativo (acaf-corporate). */
  @Post('companies/:id/monthly-statements/:monthKey/checkout-link')
  createCompanyInvoiceCheckoutLink(
    @Param('id') id: string,
    @Param('monthKey') monthKey: string,
  ) {
    return this.admin.createCompanyInvoiceCheckoutLink(id, monthKey);
  }

  /** Extrato de mensalidades (contas a receber vinculadas à empresa + faturas corporativas). */
  @Get('companies/:id/membership-fees')
  listCompanyMembershipFees(@Param('id') id: string) {
    return this.admin.listCompanyMembershipFees(id);
  }

  /** Extrato de mensalidades da rede parceira (academia) — recebíveis com pagador = rede. */
  @Get('networks/:id/membership-fees')
  listNetworkMembershipFees(@Param('id') id: string) {
    return this.admin.listNetworkMembershipFees(id);
  }

  @Get('connect-domain')
  connectDomain() {
    return this.admin.getConnectDomain();
  }

  @Patch('connect-domain')
  async updateConnectDomain(
    @Body()
    body: {
      connectFeePercent?: number;
      dailyFeePercent?: number;
      healthFeePercent?: number;
      checkInMaxRadiusKm?: number;
      gymSwitchMinCheckinsAtUnit?: number;
      corporateBenefitPerMonth?: number;
      corporateBenefitMin?: number;
      corporateBenefitMax?: number;
      connectPlans?: Array<{
        id: string;
        name: string;
        pricePerMonth: number;
        tierIndex: number;
        description: string;
      }>;
      evolutionApiBaseUrl?: string;
      evolutionApiKey?: string;
      apiPublicBaseUrl?: string;
    },
  ) {
    return await this.admin.updateConnectDomain(body);
  }

  @Get('modalities')
  listModalities(@Query('catalog') catalog?: string) {
    return this.admin.listModalities(
      catalog === 'health' ? 'health' : 'wellness',
    );
  }

  @Post('modalities')
  createModality(@Body() body: { name: string; catalog?: 'wellness' | 'health' }) {
    return this.admin.createModality(body.name, body.catalog);
  }

  @Put('modalities/reorder')
  reorderModalities(@Body() body: { ids: string[]; catalog?: 'wellness' | 'health' }) {
    return this.admin.reorderModalities(body.ids ?? [], body.catalog);
  }

  @Patch('modalities/:id')
  updateModality(
    @Param('id') id: string,
    @Body() body: { name?: string; sortOrder?: number; active?: boolean },
  ) {
    return this.admin.updateModality(id, body);
  }

  @Delete('modalities/:id')
  deleteModality(@Param('id') id: string) {
    return this.admin.deleteModality(id);
  }

  @Post('partners/backfill-health-consultation-sales')
  @ApiOperation({
    summary: 'Enriquece lançamentos de consulta avulsa no extrato parceiro (horário, profissional, especialidade).',
  })
  backfillHealthConsultationSales(
    @Body() body: { createMissingSales?: boolean },
  ) {
    return this.healthConsultationSaleBackfill.run({
      createMissingSales: body?.createMissingSales ?? true,
    });
  }
}
