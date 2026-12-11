import type { Request } from 'express';
import { parseMovlyVerticalParam } from './movly-vertical';
import { partnerAllowedUnitIds } from './partnerAccess';
import { loadStore } from './store';
import type { MovlyVertical } from './types';

type PartnerRequest = Request & {
  user: { platformUserId: string; unitIds: string[] };
};

function verticalParamFromRequest(req: PartnerRequest): string | undefined {
  const raw = req.query?.vertical;
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0];
  return undefined;
}

/** Filtra unidades do JWT pela query `?vertical=health|fitness`. */
export function unitIdsForPartnerRequest(req: PartnerRequest): string[] {
  return partnerAllowedUnitIds(loadStore(), req.user.unitIds, verticalParamFromRequest(req));
}

export function verticalQueryFromRequest(req: PartnerRequest): MovlyVertical {
  return parseMovlyVerticalParam(verticalParamFromRequest(req));
}