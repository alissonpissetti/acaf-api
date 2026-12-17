import { aggregatePayouts, type UnitScope } from './aggregatePayout';
import { recentCheckInsForPortal } from './checkInLog';
import type { PendingCheckInRequest } from './pendingCheckIn';
import { networkMovlyVertical } from './movly-vertical';
import {
  clampPlatformFeePercent,
  domainConnectFeePercent,
  domainDailyFeePercent,
  domainHealthFeePercent,
} from './platformFeePolicy';
import { createEmptyStore } from './store-normalize';
import type { DayOfWeek, UnitWeeklySchedule } from './weeklySchedule';
import { sanitizeUnitPhotosForApi } from './photoUrls';
import type { AdminManualAssociateSource, AssociateImportSource } from './associate-meta';
import { statementPayoutsFromStore } from './payoutReleases';

/** Uma linha do histórico diário de vidas pagantes (associados) para faixas de repasse. */
export type AssociateRepasseDailySnapshot = {
  /** Data civil YYYY-MM-DD (America/Sao_Paulo) */
  date: string;
  payingLivesCount: number;
  instantaneousTierId: string;
  instantaneousRepassePercent: number;
};

/** Repasse vigente após regras de permanência no histórico. */
export type AssociateRepasseEffectiveState = {
  tierId: string;
  repassePercent: number;
  /** Primeiro dia civil em que vale este repasse (após regra de permanência). */
  sinceDate: string;
  updatedAt: string;
};

export type ModalitySlotTemplate = {
  id: string;
  modality: string;
  instructorName?: string;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  capacity: number;
  active: boolean;
};

export type ModalitySlotOverride = {
  id: string;
  date: string;
  kind: 'cancel' | 'extra' | 'patch';
  slotTemplateId?: string;
  modality: string;
  instructorName?: string;
  startTime: string;
  endTime: string;
  capacity?: number;
};

export type ModalityReservationStatus = 'confirmed' | 'cancelled' | 'checked_in';

export type ModalityReservation = {
  id: string;
  unitId: string;
  occurrenceDate: string;
  slotTemplateId?: string;
  overrideId?: string;
  modality: string;
  instructorName?: string;
  startTime: string;
  endTime: string;
  holderName: string;
  holderUserId?: string;
  status: ModalityReservationStatus;
  reservedAt: string;
};

export type ConnectPlanId =
  | 'connect-start'
  | 'connect-plus'
  | 'connect-multi'
  | 'connect-pro'
  | 'connect-max'
  | 'connect-prime'
  | 'connect-elite'
  | 'connect-signature'
  | 'connect-infinite';

export type UnitPlanSpec = {
  connectPlanId: ConnectPlanId;
  enabled: boolean;
  includedModalities: string[];
  exactOnly: boolean;
};

export type DailyPassPricingRule = {
  id: string;
  label?: string;
  daysOfWeek: DayOfWeek[];
  startTime: string;
  endTime: string;
  modalities: string[];
  price: number;
  active: boolean;
};

export type DailyPassOfferKind = 'full_day' | 'window';

export type DailyPassOffer = {
  id: string;
  kind: DailyPassOfferKind;
  label: string;
  startTime: string | null;
  endTime: string | null;
  modalities: string[];
  price: number;
  pricingRuleId?: string | null;
};

export type GymUnit = {
  id: string;
  networkId: string;
  unitName: string;
  zip?: string;
  address?: string;
  number?: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state?: string;
  openHours: string;
  weeklySchedule?: UnitWeeklySchedule;
  description: string;
  modalities: string[];
  dailyPassPrice: number;
  dailyPassActive: boolean;
  dailyPassNotes: string;
  dailyPassModalities: string[];
  dailyPassPricingRules?: DailyPassPricingRule[];
  planSpecs: UnitPlanSpec[];
  heroPhotoDataUrl: string | null;
  galleryPhotoDataUrls: string[];
  /** Libera check-ins solicitados pelo app sem confirmação manual na recepção. */
  autoApproveCheckIn?: boolean;
  /** Coordenadas da unidade para check-in automático por geolocalização. */
  latitude?: number;
  longitude?: number;
  modalitySlotTemplates?: ModalitySlotTemplate[];
  modalitySlotOverrides?: ModalitySlotOverride[];
  /** Professores cadastrados na unidade (combo da programação). */
  instructors?: string[];
  /** Metadados da planilha de associados ACAF (importação admin). */
  acafAssociate?: AcafAssociateMeta;
  /** Resumo da entidade `associations` (somente respostas admin). */
  associateAssociation?: { id: string; name: string; slug: string };
  /**
   * Override opcional (%): taxa sobre planos de assinatura para esta unidade.
   * Tem precedência sobre a rede e sobre o padrão global.
   */
  connectFeePercentOverride?: number | null;
  /**
   * Override opcional (%): taxa sobre diárias para esta unidade.
   * Tem precedência sobre a rede e sobre o padrão global.
   */
  dailyFeePercentOverride?: number | null;
};

export type AcafMemberApiContact = {
  name: string;
  role: string;
  /** Só dígitos (10–11, sem DDI). */
  phone: string;
  /** Texto original/mascarado para exibição. */
  phoneDisplay: string;
  visibleOnSite?: boolean;
};

export type NetworkPartnerContactEntry = {
  id: string;
  name: string;
  role: string;
  phone: string;
  phoneDisplay?: string;
  visibleOnSite?: boolean;
  source?: 'api' | 'manual';
};

/** Cadastro de academia associada (planilha NOVA ASSINATURA e futuras importações). */
export type AcafAssociateMeta = {
  /** FK opcional da entidade `associations` (agrupador comercial / portal). */
  associationId?: string;
  /** CNPJ só dígitos — chave de upsert na reimportação. */
  cnpj: string;
  legalName: string;
  /** Rótulo da coluna «Associação» na planilha (texto livre). */
  association: string;
  /** ISO date (YYYY-MM-DD). */
  signedAt: string;
  contactEmail: string;
  importSource: AssociateImportSource | AdminManualAssociateSource;
  importedAt: string;
  /** false = removido da planilha na última sincronização (some do catálogo app). */
  listed?: boolean;
  /** Valor bruto da coluna de status na planilha, quando existir. */
  spreadsheetStatusRaw?: string;
  /**
   * Normalizado a partir da planilha: linha marcada como remoção / cancelamento
   * → unidade permanece cadastrada, só inativa no catálogo (`listed: false`).
   */
  spreadsheetStatus?: 'active' | 'remocao';
  /** Demais colunas da planilha “NOVA ASSINATURA” para cobrança e cadastro. */
  contactPhone?: string;
  /** Contatos retornados pela API de consulta da associação (snapshot da última sync). */
  memberApiContacts?: AcafMemberApiContact[];
  complement?: string;
  /** Bloqueia sync automático/manual via API de consulta da associação. */
  externalSyncLocked?: boolean;
  partnerTouchedAt?: string;
  externalMemberApi?: {
    syncLocked?: boolean;
    lastSyncedAt?: string;
    lastRemoteStatus?: boolean;
    lastRemoteFound?: boolean;
  };
};

export type StudentChannel = 'daily_pass' | 'connect_primary';

export type GymStudent = {
  id: string;
  userId?: string;
  unitId: string;
  name: string;
  email: string;
  cpf?: string;
  channel: StudentChannel;
  connectPlanId?: ConnectPlanId;
  corporateBenefitPerMonth?: number;
  employeeChargePerMonth?: number;
  planReferencePricePerMonth?: number;
  /** Slug estável da empresa empregadora. */
  companySlug?: string;
  /** Nome fantasia da empresa empregadora. */
  companyName?: string;
  checkInsThisMonth: number;
  lastVisit: string;
  dailyPassesThisMonth: number;
  dailyPassPricePaid?: number;
};

export type IssuedCheckInCode = {
  code: string;
  type: 'daily_pass' | 'connect_member';
  unitId: string;
  holderName: string;
  validUntil: string;
  pricingRuleId?: string | null;
  allowedModalities?: string[];
  validWindowStart?: string;
  validWindowEnd?: string;
  pricePaid?: number;
  occurrenceDate?: string;
  /** Consulta saúde: agendamento (acaf_health_appointments.id) que este QR confirma. */
  appointmentId?: string;
};

export type CheckInLogEntry = {
  id: string;
  unitId: string;
  code: string;
  type: 'daily_pass' | 'connect_member';
  holderName: string;
  validatedAt: string;
  receptionNote?: string;
};

export type MonthlyPayout = {
  monthLabel: string;
  dailyPassGross: number;
  dailyPassNet: number;
  connectRepasseTotal: number;
  totalNet: number;
  status: 'open' | 'processing' | 'paid';
  paidAt?: string;
  connectLines: {
    connectPlanId: ConnectPlanId;
    activeMembers: number;
    checkIns: number;
    repasseAmount: number;
  }[];
  recentDailySales: DailyPassSaleRecord[];
};

/** Linha de venda de diária / consulta avulsa no extrato do parceiro. */
export type DailyPassSaleRecord = {
  id: string;
  date: string;
  studentName: string;
  gross: number;
  feePercent: number;
  net: number;
  unitId?: string;
  /** Consulta saúde (pagamento one-time): início do atendimento (ISO). */
  appointmentStartAt?: string;
  appointmentEndAt?: string;
  professionalName?: string;
  specialty?: string;
  /** Checkout avulso (connect-one-time) que pagou esta venda. */
  connectOneTimePaymentId?: string;
  /** Estado da compensação no Asaas (espelho de `payoutReleases`). */
  settlementStatus?: PayoutReleaseStatus;
  /** Previsão de crédito do Asaas (YYYY-MM-DD). */
  estimatedCreditDate?: string;
  /** Data em que o valor ficou disponível para saque (YYYY-MM-DD). */
  availableAt?: string;
};

export type PayoutReleaseKind = 'health_consultation' | 'daily_pass';

/**
 * - pending_payment: cobrança ainda não confirmada / sem retorno do Asaas
 * - pending_credit: pago (CONFIRMED), aguardando compensação na conta Asaas
 * - available: compensado (RECEIVED) — entra no saldo de saque
 * - reversed: estornado / chargeback / excluído
 * - unlinked: venda sem cobrança Asaas vinculada (legado) — não libera saque
 */
export type PayoutReleaseStatus =
  | 'pending_payment'
  | 'pending_credit'
  | 'available'
  | 'reversed'
  | 'unlinked';

/** Valor líquido de uma venda a liberar para saque do recebedor (unidade). */
export type PayoutReleaseEntry = {
  /** Mesmo id da venda no extrato (`DailyPassSaleRecord.id`). */
  id: string;
  unitId: string;
  kind: PayoutReleaseKind;
  saleDate: string;
  holderName: string;
  gross: number;
  feePercent: number;
  net: number;
  connectOneTimePaymentId?: string;
  asaasPaymentId?: string;
  asaasStatus?: string;
  confirmedDate?: string;
  paymentDate?: string;
  estimatedCreditDate?: string;
  creditDate?: string;
  status: PayoutReleaseStatus;
  availableAt?: string;
  reversedAt?: string;
  /** Já descontada do total do mês em aberto após estorno. */
  removedFromPayoutTotals?: boolean;
  /**
   * Consulta saúde paga no app: `pending` até o profissional confirmar o atendimento (QR).
   * Enquanto pendente não entra no saldo de saque, mesmo compensada. Sem o campo = venda legada.
   */
  attendance?: 'pending' | 'confirmed';
  lastAsaasSyncAt?: string;
  createdAt: string;
  updatedAt: string;
};

/** Solicitação de saque (Pix) feita pelo parceiro no portal. */
export type WithdrawalRequestRecord = {
  id: string;
  createdAt: string;
  updatedAt: string;
  /** Valor líquido solicitado (já descontada a taxa da plataforma). */
  amount: number;
  allocations: { unitId: string; amount: number }[];
  payoutMethodId: string;
  payoutMethodLabel?: string;
  note?: string;
  status: 'registered' | 'processing' | 'paid' | 'cancelled';
  requestedByUserId?: string | null;
  paidAt?: string;
};

export type NetworkSocialContacts = {
  website: string;
  instagram: string;
  facebook: string;
  whatsapp: string;
  tiktok: string;
  youtube: string;
  linkedin: string;
};

export function emptyNetworkSocialContacts(): NetworkSocialContacts {
  return {
    website: '',
    instagram: '',
    facebook: '',
    whatsapp: '',
    tiktok: '',
    youtube: '',
    linkedin: '',
  };
}

export type MovlyVertical = 'fitness' | 'health';

export type AdminNetwork = {
  id: string;
  name: string;
  /** Academia (movly.by acaf) ou saúde (movly.saúde). Ausente = fitness. */
  movlyVertical?: MovlyVertical;
  logoUrl?: string | null;
  social?: NetworkSocialContacts;
  /**
   * Override opcional (%): taxa sobre planos de assinatura para todas as unidades desta rede.
   * Se ausente, usa o padrão global (`connectFeePercent` em Configurações).
   */
  connectFeePercentOverride?: number | null;
  /**
   * Override opcional (%): taxa sobre diárias para todas as unidades desta rede.
   * Se ausente, usa o padrão global (`dailyFeePercent` em Configurações).
   */
  dailyFeePercentOverride?: number | null;
  /** Usuário admin/comercial que cadastrou a rede parceira. */
  commercialOwnerUserId?: string | null;
  /**
   * Nome do contato principal do parceiro (responsável pelo portal / onboarding).
   */
  partnerContactName?: string | null;
  /**
   * E-mail do responsável pelo parceiro (convite de onboarding).
   * Tem prioridade sobre o e-mail da planilha ACAF por unidade.
   */
  partnerContactEmail?: string | null;
  /**
   * Celular do contato principal (11 dígitos BR). Usado no recovery de onboarding por SMS,
   * somente quando cadastrado no admin — não há fallback para telefone da planilha ACAF.
   */
  partnerContactPhone?: string | null;
  /** Contatos adicionais (API da associação e cadastro manual). */
  partnerContacts?: NetworkPartnerContactEntry[];
  /**
   * Convite de onboarding (admin): token em claro para remontar o link estável na UI.
   * Não expor fora da API admin autenticada.
   */
  partnerOnboardingInviteToken?: string | null;
  partnerOnboardingInviteExpiresAt?: string | null;
  /** Convite de equipe (admin), mesma regra do onboarding. */
  partnerTeamInviteToken?: string | null;
  partnerTeamInviteExpiresAt?: string | null;
  /**
   * Convite do gestor da clínica (Saúde, admin): token em claro do último link gerado, para
   * remontar o link na UI após recarregar (mesma regra dos convites Wellness acima).
   * Não expor fora da API admin autenticada.
   */
  healthClinicManagerInviteToken?: string | null;
  healthClinicManagerInviteExpiresAt?: string | null;
  /**
   * Campo legado; CNPJ pertence à unidade (`acafAssociate.cnpj`), não à rede.
   * Mantido opcional para dados antigos — novas importações ACAF não preenchem.
   */
  cnpj?: string | null;
  /** Rede criada manualmente no admin (não pela importação ACAF). */
  createdFromAdmin?: boolean;
};

export type ApiStore = {
  networkId: string;
  networkName: string;
  networks: AdminNetwork[];
  activeUnitId: string;
  units: GymUnit[];
  students: GymStudent[];
  payoutsByUnit: Record<string, MonthlyPayout>;
  /** Últimos meses por unidade (mais antigo → mais recente). */
  payoutHistoryByUnit: Record<string, MonthlyPayout[]>;
  issuedCodes: IssuedCheckInCode[];
  checkInLog: CheckInLogEntry[];
  pendingCheckIns: PendingCheckInRequest[];
  modalityReservations?: ModalityReservation[];
  /** Assinantes com plano registrados pelo app (titular → academia principal). */
  connectMembers?: ConnectMemberRecord[];
  /** Histórico de trocas de academia principal. */
  primaryGymChanges?: PrimaryGymChangeRecord[];
  /** Snapshots diários de vidas pagantes (associados) para faixas de repasse — auditável. */
  associateRepasseSnapshots?: AssociateRepasseDailySnapshot[];
  /** Repasse vigente após regras de permanência (90d para melhorar, 30d para reduzir). */
  associateRepasseEffective?: AssociateRepasseEffectiveState | null;
  /** Pagamentos avulsos (consulta/diária) até gateway — sobrevive restart da API. */
  connectOneTimeCheckouts?: Record<string, ConnectOneTimeCheckoutRecord>;
  /** Liberação de saldo por venda paga (compensação Asaas → saque). */
  payoutReleases?: PayoutReleaseEntry[];
  /** Saques solicitados pelos parceiros. */
  withdrawalRequests?: WithdrawalRequestRecord[];
};

export type ConnectOneTimeCheckoutRecord = {
  userId: string;
  amount: number;
  method: 'pix' | 'credit_card' | 'apple_pay';
  status: 'pix_pending' | 'paid' | 'consumed' | 'refunded';
  createdAt: number;
  pixSessionId?: string;
  asaasPaymentId?: string;
  /** Último status Asaas conhecido e datas de compensação (YYYY-MM-DD). */
  asaasStatus?: string;
  confirmedDate?: string;
  paymentDate?: string;
  estimatedCreditDate?: string;
  creditDate?: string;
};

/** Plano mensal contratado em uma unidade parceira (tier alinhado ao plano Movly do titular). */
export type UnitGymSubscriptionRecord = {
  unitId: string;
  unitName: string;
  planId: string;
  connectPlanId: ConnectPlanId;
  planName: string;
  pricePerMonth: number;
  since: string;
};

export type ConnectSavedPaymentMethodRecord = {
  id: string;
  brand: string;
  lastFour: string;
  holderName: string;
  expiryMonth: string;
  expiryYear: string;
  isDefault: boolean;
  addedAt: string;
  /** Cartão já confirmado no Asaas para cobrança recorrente (sem token armazenado). */
  usedForSubscription?: boolean;
  /** Token Asaas (`creditCardTokenization`) — reutilizado sem pedir PAN/CVV de novo. */
  asaasToken?: string;
  /** Usuário plataforma (MariaDB) que cadastrou o cartão. */
  addedByUserId?: string;
};

export type ConnectMemberRecord = {
  holderKey: string;
  holderName: string;
  connectPlanId: ConnectPlanId;
  active: boolean;
  since: string;
  primaryUnitId: string | null;
  primaryUnitName: string | null;
  primaryChosenAt: string | null;
  primaryFirstCheckInAt: string | null;
  primaryCheckInsSinceFirst: number;
  /** Assinatura local do plano na unidade (carteira / check-in nesta academia). */
  unitSubscription?: UnitGymSubscriptionRecord | null;
  companyId?: string;
  companyName?: string;
  /** Repasse mensal da empresa (subsídio vigente na assinatura). */
  corporateSubsidyPerMonth?: number;
  corporateBenefitPerMonth?: number;
  employeeChargePerMonth?: number;
  planReferencePricePerMonth?: number;
  /** IDs no Asaas após checkout com cartão. */
  asaasCustomerId?: string;
  asaasSubscriptionId?: string;
  cardLastFour?: string;
  /** Cartões salvos do titular (metadados — sem PAN). */
  savedPaymentMethods?: ConnectSavedPaymentMethodRecord[];
  /** Usuário da plataforma (cliente) vinculado no checkout ou cadastro. */
  userId?: string;
  holderCpf?: string;
  holderEmail?: string;
  holderPhone?: string;
  /** Recebível da plataforma após downgrade (ciclo corrente já pago no tier anterior). */
  planChangeReceivableAmount?: number;
  planChangeReceivableId?: string;
  lastPlanChangeAt?: string;
  lastPlanChangeFromPlanId?: ConnectPlanId;
  /** Unidade parceira vinculada para futuro adiantamento (cartão adiantado). */
  financePartnerUnitId?: string | null;
  financeAdvanceEligible?: boolean;
  lastSyncedAsaasPaymentId?: string | null;
  lastSyncedAsaasPaymentAt?: string | null;
  financePartnerShare?: {
    grossValue: number;
    netValue: number | null;
    gatewayFee: number | null;
    estimatedCreditDate: string | null;
    asaasPaymentId: string;
    holderKey: string;
  } | null;
};

export type PrimaryGymChangeRecord = {
  id: string;
  holderKey: string;
  fromUnitId: string | null;
  fromUnitName: string | null;
  toUnitId: string;
  toUnitName: string;
  changedAt: string;
};

export type { UnitScope };

export type PortalPayload = {
  loggedIn: boolean;
  networkId: string;
  networkName: string;
  defaultConnectFeePercent: number;
  defaultDailyFeePercent: number;
  /** Padrão global Saúde (Configurações · healthFeePercent). */
  defaultHealthFeePercent: number;
  networkConnectFeePercentOverride: number | null;
  networkDailyFeePercentOverride: number | null;
  activeUnitId: string;
  unitScope: UnitScope;
  units: GymUnit[];
  students: GymStudent[];
  payout: MonthlyPayout;
  payoutsByUnit: Record<string, MonthlyPayout>;
  payoutHistoryByUnit: Record<string, MonthlyPayout[]>;
  checkInLog: CheckInLogEntry[];
};

export function portalFeeFieldsFromStore(store: ApiStore): Pick<
  PortalPayload,
  | 'defaultConnectFeePercent'
  | 'defaultDailyFeePercent'
  | 'defaultHealthFeePercent'
  | 'networkConnectFeePercentOverride'
  | 'networkDailyFeePercentOverride'
> {
  const net = store.networks.find((n) => n.id === store.networkId);
  const healthNetwork = networkMovlyVertical(net) === 'health';
  const connect = healthNetwork ? domainHealthFeePercent() : domainConnectFeePercent();
  const daily = healthNetwork ? domainHealthFeePercent() : domainDailyFeePercent();
  const health = domainHealthFeePercent();
  return {
    defaultConnectFeePercent: connect,
    defaultDailyFeePercent: daily,
    defaultHealthFeePercent: health,
    networkConnectFeePercentOverride:
      net?.connectFeePercentOverride != null && Number.isFinite(net.connectFeePercentOverride)
        ? clampPlatformFeePercent(net.connectFeePercentOverride)
        : null,
    networkDailyFeePercentOverride:
      net?.dailyFeePercentOverride != null && Number.isFinite(net.dailyFeePercentOverride)
        ? clampPlatformFeePercent(net.dailyFeePercentOverride)
        : null,
  };
}

export function portalPayloadFromStore(
  store: ApiStore,
  loggedIn: boolean,
  unitScope: UnitScope = 'single',
): PortalPayload {
  // Extrato do portal: só vendas com data de liberação ou previsão de recebimento.
  const { payoutsByUnit, payoutHistoryByUnit } = statementPayoutsFromStore(store);

  const feeFields = portalFeeFieldsFromStore(store);

  if (unitScope === 'all') {
    return {
      loggedIn,
      networkId: store.networkId,
      networkName: store.networkName,
      ...feeFields,
      activeUnitId: store.activeUnitId,
      unitScope: 'all',
      units: store.units.map(sanitizeUnitPhotosForApi),
      students: store.students,
      payout: aggregatePayouts(payoutsByUnit),
      payoutsByUnit,
      payoutHistoryByUnit,
      checkInLog: recentCheckInsForPortal(store.checkInLog, undefined, 80, store.units),
    };
  }

  const payout =
    payoutsByUnit[store.activeUnitId] ??
    Object.values(payoutsByUnit)[0] ??
    aggregatePayouts(payoutsByUnit);
  const students = store.students.filter((s) => s.unitId === store.activeUnitId);
  const checkInLog = recentCheckInsForPortal(store.checkInLog, store.activeUnitId, 50, store.units);

  return {
    loggedIn,
    networkId: store.networkId,
    networkName: store.networkName,
    ...feeFields,
    activeUnitId: store.activeUnitId,
    unitScope: 'single',
    units: store.units.map(sanitizeUnitPhotosForApi),
    students,
    payout,
    payoutsByUnit,
    payoutHistoryByUnit,
    checkInLog,
  };
}
