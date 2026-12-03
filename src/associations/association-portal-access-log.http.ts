import type { Request } from 'express';

/** Enviado só pelo app acaf-association — evita confundir com login do console Movly (mesmo POST /auth/login). */
export const ASSOCIATION_PORTAL_CLIENT_HEADER = 'x-movly-client';
export const ASSOCIATION_PORTAL_CLIENT_VALUE = 'association-portal';

export function isAssociationPortalClientRequest(req?: Request): boolean {
  if (!req) return false;
  const raw = req.headers[ASSOCIATION_PORTAL_CLIENT_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value ?? '').trim().toLowerCase() === ASSOCIATION_PORTAL_CLIENT_VALUE;
}

export function clientIpFromRequest(req?: Request): string | null {
  if (!req) return null;
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0]?.trim().slice(0, 64) || null;
  }
  if (Array.isArray(xff) && xff[0]) {
    return String(xff[0]).trim().slice(0, 64);
  }
  const socketIp = req.socket?.remoteAddress;
  return socketIp ? String(socketIp).slice(0, 64) : null;
}

export function userAgentFromRequest(req?: Request): string | null {
  if (!req) return null;
  const raw = req.headers['user-agent'];
  if (!raw || typeof raw !== 'string') return null;
  return raw.trim().slice(0, 500) || null;
}