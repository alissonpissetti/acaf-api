export type MemberConsultPhone = {
  telefone: string;
  nome?: string;
  cargo?: string;
  visivel_site?: boolean;
};

export type MemberConsultAddress = {
  cep?: string | null;
  estado?: string | null;
  cidade?: string | null;
  rua?: string | null;
  bairro?: string | null;
  numero?: string | null;
  complemento?: string | null;
};

export type MemberConsultFoundResponse = {
  encontrado: true;
  razao_social: string;
  nome_fantasia: string;
  cnpj: string;
  status: boolean;
  telefones?: MemberConsultPhone[];
  endereco?: MemberConsultAddress;
};

export type MemberConsultNotFoundResponse = {
  encontrado: false;
};

export type MemberConsultResponse = MemberConsultFoundResponse | MemberConsultNotFoundResponse;

export type MemberConsultSyncChange = {
  field: string;
  from: string | boolean | null;
  to: string | boolean | null;
};

export type MemberConsultApiTraceDto = {
  httpStatus: number;
  requestUrl: string;
  cnpjQueried: string;
  encontrado: boolean;
  remoteStatus: boolean | null;
  remoteCnpj: string | null;
  razaoSocial: string | null;
  nomeFantasia: string | null;
  responsePreview: string;
  /** Corpo JSON da resposta (pretty-print quando possível). */
  responseJson?: string;
};

export type MemberConsultFieldCompareStatus =
  | 'match'
  | 'empty_movly'
  | 'will_fill'
  | 'diff'
  | 'empty_both'
  | 'blocked';

export type MemberConsultFieldCompare = {
  field: string;
  label: string;
  movly: string | null;
  api: string | null;
  status: MemberConsultFieldCompareStatus;
};

export type MemberConsultListItem = {
  razao_social: string;
  nome_fantasia: string;
  cnpj: string;
  status: boolean;
  created_at?: string;
};

export type MemberConsultCompareStatus = 'in_both' | 'only_movly' | 'only_api';

/** Mesmo critério do badge Portal em Parceiros (exceto «Com acesso», que fica em excludedRows). */
export type MemberConsultPortalAccess = 'with_access' | 'invite_pending' | 'without_access';

export type MemberConsultSyncExcludedRow = {
  cnpj: string;
  unitId: string;
  unitName: string | null;
  portalAccess: 'with_access';
};

export type MemberConsultSyncPreviewCounts = {
  totalRows: number;
  withChanges: number;
  noChange: number;
  newApi: number;
  errors: number;
};

export type MemberConsultSyncRowResult = {
  cnpj: string;
  unitId: string | null;
  unitName: string | null;
  /** @deprecated use syncLocked — mantido para compat. */
  protected: boolean;
  /** Bloqueio manual na unidade (não confundir com «Com acesso»). */
  syncLocked?: boolean;
  /** Portal parceiro (só em linhas elegíveis à sync). */
  portalAccess?: Exclude<MemberConsultPortalAccess, 'with_access'>;
  compareStatus?: MemberConsultCompareStatus;
  apiTrace?: MemberConsultApiTraceDto;
  action:
    | 'skipped'
    | 'skipped_locked'
    | 'not_found_report'
    | 'api_error'
    | 'no_change'
    | 'status_only'
    | 'fill_empty'
    | 'would_create'
    | 'created'
    | 'catalog_only_api'
    | 'catalog_only_api_detail';
  error?: string;
  changes: MemberConsultSyncChange[];
  /** Movly × API para a UI (telefone, e-mail, etc.). */
  compareFields?: MemberConsultFieldCompare[];
};

export type MemberConsultSyncDiagnostics = {
  apiBaseUrl: string;
  unitsScanned: number;
  apiFound: number;
  apiNotFound: number;
  apiErrors: number;
  /** Unidades com onboarding concluído — excluídas da sincronização. */
  skippedOnboarding?: number;
  apiListTotal?: number;
  apiListLimited?: boolean;
  catalogListRequestUrl?: string;
  catalogListHttpStatus?: number;
  catalogListResponseJson?: string;
};

export type MemberConsultCatalogSummary = {
  onlyMovly: number;
  onlyApi: number;
  inBoth: number;
  pendingUpdates: number;
  /** Unidades com onboarding do portal — fora da sincronização. */
  skippedOnboarding?: number;
};

export type MemberConsultSyncSummary = {
  dryRun: boolean;
  associationId: string;
  processed: number;
  updated: number;
  unchanged: number;
  skipped: number;
  errors: number;
  wouldCreate: number;
  created: number;
  catalogCompare?: boolean;
  /** Data «desde» persistida nesta execução (catálogo). */
  catalogListDesde?: string | null;
  summary?: MemberConsultCatalogSummary;
  diagnostics?: MemberConsultSyncDiagnostics;
  /** Redes «Com acesso» — fora da prévia operacional. */
  excludedRows?: MemberConsultSyncExcludedRow[];
  previewCounts?: MemberConsultSyncPreviewCounts;
  rows: MemberConsultSyncRowResult[];
};

export type MemberConsultAutoSyncLastSummary = {
  dayKey: string;
  finishedAt: string;
  processed: number;
  updated: number;
  errors: number;
  errorSamples?: string[];
};