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
};

export type MemberConsultSyncRowResult = {
  cnpj: string;
  unitId: string | null;
  unitName: string | null;
  protected: boolean;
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
    | 'created';
  error?: string;
  changes: MemberConsultSyncChange[];
};

export type MemberConsultSyncDiagnostics = {
  apiBaseUrl: string;
  unitsScanned: number;
  apiFound: number;
  apiNotFound: number;
  apiErrors: number;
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
  diagnostics?: MemberConsultSyncDiagnostics;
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