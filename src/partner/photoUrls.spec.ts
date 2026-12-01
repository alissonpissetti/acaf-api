import {
  ensureUnitHeroFromGallery,
  normalizeNextcloudPublicUrl,
  resolveCatalogPhotoUrl,
} from './photoUrls';

describe('normalizeNextcloudPublicUrl', () => {
  it('converte link de share /download em URL direta HTTPS', () => {
    expect(
      normalizeNextcloudPublicUrl('http://storage.sejamovly.com/s/5Yt3TxHgoLcHRt7/download'),
    ).toBe('https://storage.sejamovly.com/public.php/dav/files/5Yt3TxHgoLcHRt7');
  });

  it('força HTTPS em public.php já existente', () => {
    expect(
      normalizeNextcloudPublicUrl('http://storage.sejamovly.com/public.php/dav/files/abc'),
    ).toBe('https://storage.sejamovly.com/public.php/dav/files/abc');
  });
});

describe('ensureUnitHeroFromGallery', () => {
  it('define capa com a primeira foto da galeria quando não há capa', () => {
    const unit = {
      heroPhotoDataUrl: null,
      galleryPhotoDataUrls: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
    };
    expect(ensureUnitHeroFromGallery(unit)).toBe(true);
    expect(unit.heroPhotoDataUrl).toBe('https://example.com/a.jpg');
  });

  it('não altera se já há capa', () => {
    const unit = {
      heroPhotoDataUrl: 'https://example.com/cover.jpg',
      galleryPhotoDataUrls: ['https://example.com/a.jpg'],
    };
    expect(ensureUnitHeroFromGallery(unit)).toBe(false);
    expect(unit.heroPhotoDataUrl).toBe('https://example.com/cover.jpg');
  });
});

describe('resolveCatalogPhotoUrl', () => {
  it('normaliza URL remota do storage', () => {
    expect(
      resolveCatalogPhotoUrl(
        'http://storage.sejamovly.com/s/token/download',
        '/api/catalog/units/u1/hero',
      ),
    ).toBe('https://storage.sejamovly.com/public.php/dav/files/token');
  });
});