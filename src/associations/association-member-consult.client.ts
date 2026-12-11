import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { normalizeCnpj } from '../users/person.utils';
import { DEFAULT_MEMBER_CONSULT_API_BASE_URL } from './association-member-consult.constants';
import type {
  MemberConsultFoundResponse,
  MemberConsultListItem,
  MemberConsultResponse,
} from './association-member-consult.types';

const REQUEST_TIMEOUT_MS = 15_000;

export type MemberConsultApiTrace = {
  httpStatus: number;
  requestUrl: string;
  cnpjQueried: string;
  encontrado: boolean;
  remoteStatus: boolean | null;
  remoteCnpj: string | null;
  razaoSocial: string | null;
  nomeFantasia: string | null;
  responsePreview: string;
  responseJson: string;
};

export type MemberConsultConsultResult = {
  data: MemberConsultResponse;
  trace: MemberConsultApiTrace;
};

export type MemberConsultListFilters = {
  status?: boolean;
  desde?: string;
};

export type MemberConsultListTrace = {
  httpStatus: number;
  requestUrl: string;
  total: number;
  responsePreview: string;
  responseJson: string;
};

const MAX_RESPONSE_JSON = 120_000;

function formatResponseJson(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  try {
    const pretty = JSON.stringify(JSON.parse(trimmed), null, 2);
    if (pretty.length <= MAX_RESPONSE_JSON) return pretty;
    return `${pretty.slice(0, MAX_RESPONSE_JSON)}\n… [truncado]`;
  } catch {
    if (trimmed.length <= MAX_RESPONSE_JSON) return trimmed;
    return `${trimmed.slice(0, MAX_RESPONSE_JSON)}\n… [truncado]`;
  }
}

export type MemberConsultListResult = {
  associados: MemberConsultListItem[];
  trace: MemberConsultListTrace;
};

const API_LIST_LIMIT = 200;

function buildRequestUrl(baseUrl: string, cnpj: string): string {
  const urlBase = baseUrl.replace(/\/+$/, '');
  const url = new URL(urlBase);
  url.searchParams.set('cnpj', cnpj);
  return url.toString();
}

function buildListRequestUrl(baseUrl: string, filters: MemberConsultListFilters = {}): string {
  const urlBase = baseUrl.replace(/\/+$/, '');
  const url = new URL(urlBase);
  if (filters.status === true || filters.status === false) {
    url.searchParams.set('status', filters.status ? 'true' : 'false');
  }
  if (filters.desde?.trim()) {
    url.searchParams.set('desde', filters.desde.trim());
  }
  return url.toString();
}

function buildApiHeaders(apiKey: string, extraHeaders?: Record<string, string>): HeadersInit {
  return {
    'x-api-key': apiKey.trim(),
    Accept: 'application/json',
    ...(extraHeaders ?? {}),
  };
}

function normalizeListPayload(raw: unknown): MemberConsultListItem[] {
  if (typeof raw !== 'object' || raw === null) {
    throw new BadRequestException('Resposta inesperada da listagem (não é JSON objeto).');
  }
  const body = raw as Record<string, unknown>;
  if (!Array.isArray(body.associados)) {
    throw new BadRequestException('Resposta inesperada da listagem (sem campo «associados»).');
  }
  return body.associados.map((item) => {
    if (typeof item !== 'object' || item === null) {
      throw new BadRequestException('Item inválido na listagem de associados.');
    }
    const row = item as Record<string, unknown>;
    return {
      razao_social: String(row.razao_social ?? '').trim(),
      nome_fantasia: String(row.nome_fantasia ?? '').trim(),
      cnpj: normalizeCnpj(String(row.cnpj ?? '')),
      status: row.status === true || row.status === 'true' || row.status === 1,
      created_at: row.created_at != null ? String(row.created_at) : undefined,
    };
  });
}

function normalizeConsultPayload(raw: unknown): MemberConsultResponse {
  if (typeof raw !== 'object' || raw === null) {
    throw new BadRequestException('Resposta inesperada da API de consulta (não é JSON objeto).');
  }
  const body = raw as Record<string, unknown>;
  if (!('encontrado' in body)) {
    throw new BadRequestException('Resposta inesperada da API de consulta (sem campo «encontrado»).');
  }
  const encontradoRaw = body.encontrado;
  const isFound =
    encontradoRaw === true ||
    encontradoRaw === 'true' ||
    encontradoRaw === 1 ||
    encontradoRaw === '1';
  const isNotFound =
    encontradoRaw === false ||
    encontradoRaw === 'false' ||
    encontradoRaw === 0 ||
    encontradoRaw === '0';
  if (!isFound && !isNotFound) {
    throw new BadRequestException('Resposta inesperada da API de consulta (valor de «encontrado» inválido).');
  }
  if (isNotFound) {
    return { encontrado: false };
  }
  return {
    encontrado: true,
    razao_social: String(body.razao_social ?? '').trim(),
    nome_fantasia: String(body.nome_fantasia ?? '').trim(),
    cnpj: normalizeCnpj(String(body.cnpj ?? '')),
    status: body.status === true || body.status === 'true' || body.status === 1,
    telefones: normalizeConsultTelefones(body.telefones),
    endereco: typeof body.endereco === 'object' && body.endereco ? (body.endereco as MemberConsultFoundResponse['endereco']) : undefined,
  };
}

function compactResponsePreview(rawText: string, max = 480): string {
  const formatted = formatResponseJson(rawText);
  if (!formatted) return '';
  if (formatted.length <= max) return formatted;
  return `${formatted.slice(0, max)}…`;
}

function normalizeConsultTelefones(
  raw: unknown,
): MemberConsultFoundResponse['telefones'] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((item) => {
    if (typeof item !== 'object' || item === null) {
      return { telefone: '', nome: '', cargo: '' };
    }
    const row = item as Record<string, unknown>;
    const telefone = String(row.telefone ?? '').trim();
    const nome = String(row.nome ?? '').trim();
    const cargo = String(row.cargo ?? '').trim();
    return {
      telefone,
      nome,
      cargo,
      visivel_site: row.visivel_site === true,
    };
  });
}

export function traceFromConsult(result: MemberConsultConsultResult): MemberConsultApiTrace {
  const { trace } = result;
  return trace;
}

export { API_LIST_LIMIT };

@Injectable()
export class AssociationMemberConsultClient {
  async listWithTrace(
    baseUrl: string | null | undefined,
    apiKey: string,
    filters: MemberConsultListFilters = {},
    extraHeaders?: Record<string, string>,
  ): Promise<MemberConsultListResult> {
    const key = apiKey.trim();
    if (!key) {
      throw new BadRequestException('Configure a chave de consulta de associados na associação.');
    }
    const resolvedBase = (baseUrl?.trim() || DEFAULT_MEMBER_CONSULT_API_BASE_URL).replace(/\/+$/, '');
    const requestUrl = buildListRequestUrl(resolvedBase, filters);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let httpStatus = 0;
    let rawText = '';

    try {
      const response = await fetch(requestUrl, {
        method: 'GET',
        headers: buildApiHeaders(key, extraHeaders),
        signal: controller.signal,
      });
      httpStatus = response.status;
      rawText = await response.text();

      if (response.status === 401) {
        throw new UnauthorizedException('Chave de consulta recusada pela API da associação (401).');
      }
      if (response.status === 400) {
        const detail = rawText.trim().slice(0, 200);
        throw new BadRequestException(
          detail ? `Listagem rejeitada (400): ${detail}` : 'Listagem rejeitada pela API (400).',
        );
      }
      if (!response.ok) {
        const detail = rawText.trim().slice(0, 200);
        throw new BadRequestException(
          detail ? `Falha na listagem (HTTP ${response.status}): ${detail}` : `Falha na listagem (HTTP ${response.status}).`,
        );
      }

      let parsed: unknown;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        throw new BadRequestException(
          `Resposta não é JSON válido (HTTP ${httpStatus}): ${rawText.trim().slice(0, 180)}`,
        );
      }

      const associados = normalizeListPayload(parsed);
      const trace: MemberConsultListTrace = {
        httpStatus,
        requestUrl,
        total: associados.length,
        responsePreview: rawText.trim().slice(0, 280) || `{"associados":[...${associados.length}]}`,
        responseJson: formatResponseJson(rawText),
      };
      return { associados, trace };
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof UnauthorizedException) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new BadRequestException('Tempo esgotado ao listar associados na API.');
      }
      throw new BadRequestException('Não foi possível contactar a API de consulta de associados.');
    } finally {
      clearTimeout(timer);
    }
  }

  async consultWithTrace(
    baseUrl: string | null | undefined,
    apiKey: string,
    rawCnpj: string,
    extraHeaders?: Record<string, string>,
  ): Promise<MemberConsultConsultResult> {
    const cnpj = normalizeCnpj(rawCnpj);
    if (cnpj.length !== 14) {
      throw new BadRequestException('CNPJ inválido: informe 14 dígitos.');
    }
    const key = apiKey.trim();
    if (!key) {
      throw new BadRequestException('Configure a chave de consulta de associados na associação.');
    }

    const resolvedBase = (baseUrl?.trim() || DEFAULT_MEMBER_CONSULT_API_BASE_URL).replace(/\/+$/, '');
    const requestUrl = buildRequestUrl(resolvedBase, cnpj);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let httpStatus = 0;
    let rawText = '';

    try {
      const response = await fetch(requestUrl, {
        method: 'GET',
        headers: buildApiHeaders(key, extraHeaders),
        signal: controller.signal,
      });
      httpStatus = response.status;
      rawText = await response.text();

      if (response.status === 401) {
        throw new UnauthorizedException('Chave de consulta recusada pela API da associação (401).');
      }
      if (response.status === 400) {
        const detail = rawText.trim().slice(0, 200);
        throw new BadRequestException(
          detail
            ? `CNPJ rejeitado pela API (400): ${detail}`
            : 'CNPJ rejeitado pela API da associação (400).',
        );
      }
      if (!response.ok) {
        const detail = rawText.trim().slice(0, 200);
        throw new BadRequestException(
          detail
            ? `Falha na consulta (HTTP ${response.status}): ${detail}`
            : `Falha na consulta (HTTP ${response.status}).`,
        );
      }

      let parsed: unknown;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        throw new BadRequestException(
          `Resposta não é JSON válido (HTTP ${httpStatus}): ${rawText.trim().slice(0, 180)}`,
        );
      }

      const data = normalizeConsultPayload(parsed);
      const trace: MemberConsultApiTrace = {
        httpStatus,
        requestUrl,
        cnpjQueried: cnpj,
        encontrado: data.encontrado === true,
        remoteStatus: data.encontrado ? data.status : null,
        remoteCnpj: data.encontrado ? data.cnpj || null : null,
        razaoSocial: data.encontrado ? data.razao_social || null : null,
        nomeFantasia: data.encontrado ? data.nome_fantasia || null : null,
        responsePreview: compactResponsePreview(rawText),
        responseJson: formatResponseJson(rawText),
      };
      return { data, trace };
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof UnauthorizedException) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new BadRequestException('Tempo esgotado ao consultar a API de associados.');
      }
      throw new BadRequestException('Não foi possível contactar a API de consulta de associados.');
    } finally {
      clearTimeout(timer);
    }
  }

  async consult(
    baseUrl: string | null | undefined,
    apiKey: string,
    rawCnpj: string,
  ): Promise<MemberConsultResponse> {
    const result = await this.consultWithTrace(baseUrl, apiKey, rawCnpj);
    return result.data;
  }
}