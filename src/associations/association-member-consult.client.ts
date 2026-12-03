import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { normalizeCnpj } from '../users/person.utils';
import { DEFAULT_MEMBER_CONSULT_API_BASE_URL } from './association-member-consult.constants';
import type { MemberConsultFoundResponse, MemberConsultResponse } from './association-member-consult.types';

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
};

export type MemberConsultConsultResult = {
  data: MemberConsultResponse;
  trace: MemberConsultApiTrace;
};

function buildRequestUrl(baseUrl: string, cnpj: string): string {
  const urlBase = baseUrl.replace(/\/+$/, '');
  const url = new URL(urlBase);
  url.searchParams.set('cnpj', cnpj);
  return url.toString();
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
    telefones: Array.isArray(body.telefones) ? (body.telefones as MemberConsultFoundResponse['telefones']) : undefined,
    endereco: typeof body.endereco === 'object' && body.endereco ? (body.endereco as MemberConsultFoundResponse['endereco']) : undefined,
  };
}

function responsePreview(data: MemberConsultResponse): string {
  if (!data.encontrado) {
    return '{"encontrado":false}';
  }
  const parts = [
    `"encontrado":true`,
    data.razao_social ? `"razao_social":"${data.razao_social.slice(0, 80)}"` : null,
    data.nome_fantasia ? `"nome_fantasia":"${data.nome_fantasia.slice(0, 80)}"` : null,
    `"status":${data.status}`,
    data.cnpj ? `"cnpj":"${data.cnpj}"` : null,
  ].filter(Boolean);
  return `{${parts.join(', ')}}`;
}

export function traceFromConsult(result: MemberConsultConsultResult): MemberConsultApiTrace {
  const { data, trace } = result;
  return trace;
}

@Injectable()
export class AssociationMemberConsultClient {
  async consultWithTrace(
    baseUrl: string | null | undefined,
    apiKey: string,
    rawCnpj: string,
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
        headers: { 'x-api-key': key, Accept: 'application/json' },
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
        responsePreview: data.encontrado ? responsePreview(data) : rawText.trim().slice(0, 280) || responsePreview(data),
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