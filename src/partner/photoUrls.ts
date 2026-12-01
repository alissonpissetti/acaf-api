import type { GymUnit } from './types';

export function isRemotePhotoUrl(url: string | null | undefined): boolean {
  return Boolean(url?.startsWith('http://') || url?.startsWith('https://'));
}

export function isDataPhotoUrl(url: string | null | undefined): boolean {
  return Boolean(url?.startsWith('data:'));
}

/** Sem capa definida: usa a primeira foto da galeria. Retorna true se alterou a unidade. */
export function ensureUnitHeroFromGallery(unit: Pick<GymUnit, 'heroPhotoDataUrl' | 'galleryPhotoDataUrls'>): boolean {
  if (unit.heroPhotoDataUrl?.trim()) return false;
  const first = unit.galleryPhotoDataUrls?.[0]?.trim();
  if (!first) return false;
  unit.heroPhotoDataUrl = first;
  return true;
}

/**
 * Link público estável do Nextcloud (HTTPS, sem cadeia /s/.../download).
 * Evita imagem quebrada no admin local (http://) quando o storage redireciona https → http.
 */
export function normalizeNextcloudPublicUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (isDataPhotoUrl(url)) return url;
  if (!isRemotePhotoUrl(url)) return url;

  const token = url.match(/\/s\/([^/?#]+)/)?.[1];
  if (token) {
    try {
      const origin = new URL(url).origin.replace(/^http:\/\//i, 'https://');
      return `${origin}/public.php/dav/files/${encodeURIComponent(token)}`;
    } catch {
      return url.replace(/^http:\/\//i, 'https://');
    }
  }

  if (url.includes('/public.php/dav/files/')) {
    return url.replace(/^http:\/\//i, 'https://');
  }

  return url.replace(/^http:\/\//i, 'https://');
}

export function withAdminUnitPhotos<T extends Pick<GymUnit, 'heroPhotoDataUrl' | 'galleryPhotoDataUrls'>>(
  unit: T,
): T {
  return {
    ...unit,
    heroPhotoDataUrl: normalizeNextcloudPublicUrl(unit.heroPhotoDataUrl),
    galleryPhotoDataUrls: (unit.galleryPhotoDataUrls ?? []).map(
      (ref) => normalizeNextcloudPublicUrl(ref) ?? ref,
    ),
  };
}

/** Retorna URL pública do storage ou caminho proxy legado para data URLs. */
export function resolveCatalogPhotoUrl(
  photoRef: string | null | undefined,
  proxyPath: string,
): string | null {
  if (!photoRef) return null;
  if (isRemotePhotoUrl(photoRef)) return normalizeNextcloudPublicUrl(photoRef);
  if (isDataPhotoUrl(photoRef)) return proxyPath;
  return photoRef.startsWith('/') ? photoRef : proxyPath;
}

/** Expõe apenas referências remotas — fotos ficam no storage, não no payload JSON. */
export function sanitizeUnitPhotosForApi(unit: GymUnit): GymUnit {
  return {
    ...unit,
    heroPhotoDataUrl: isRemotePhotoUrl(unit.heroPhotoDataUrl)
      ? normalizeNextcloudPublicUrl(unit.heroPhotoDataUrl)
      : null,
    galleryPhotoDataUrls: unit.galleryPhotoDataUrls
      .filter(isRemotePhotoUrl)
      .map((ref) => normalizeNextcloudPublicUrl(ref) ?? ref),
  };
}
