import type { GymUnit } from '../partner/types';
import {
  isUnitProtectedForMemberSync,
  mergeMemberConsultIntoUnit,
} from './association-member-consult.merge';

const baseUnit = (): GymUnit => ({
  id: 'g_test',
  networkId: 'net_test',
  unitName: 'Academia',
  neighborhood: 'Centro',
  city: 'SP',
  openHours: '',
  description: '',
  modalities: [],
  dailyPassPrice: 0,
  dailyPassActive: false,
  dailyPassNotes: '',
  dailyPassModalities: [],
  planSpecs: [],
  heroPhotoDataUrl: null,
  galleryPhotoDataUrls: [],
  acafAssociate: {
    cnpj: '12345678000199',
    legalName: 'Academia Ltda',
    association: 'ACAF',
    signedAt: '2026-01-01',
    contactEmail: '',
    importSource: 'acaf_associates_xlsx',
    importedAt: '2026-01-01',
    listed: true,
  },
});

describe('association-member-consult.merge', () => {
  it('unidade protegida só altera listed', () => {
    const unit = baseUnit();
    const result = mergeMemberConsultIntoUnit({
      unit,
      protected: true,
      syncedAt: '2026-12-02T00:00:00.000Z',
      data: {
        encontrado: true,
        razao_social: 'Outra Razão',
        nome_fantasia: 'Outro Nome',
        cnpj: '12345678000199',
        status: false,
      },
    });
    expect(result.action).toBe('status_only');
    expect(result.nextUnit.acafAssociate?.listed).toBe(false);
    expect(result.nextUnit.unitName).toBe('Academia');
    expect(result.nextUnit.acafAssociate?.legalName).toBe('Academia Ltda');
  });

  it('unidade não protegida preenche somente vazios', () => {
    const unit = { ...baseUnit(), zip: '', address: '', unitName: '' };
    const result = mergeMemberConsultIntoUnit({
      unit,
      protected: false,
      syncedAt: '2026-12-02T00:00:00.000Z',
      data: {
        encontrado: true,
        razao_social: 'Academia Ltda',
        nome_fantasia: 'Academia Top',
        cnpj: '12345678000199',
        status: true,
        endereco: {
          cep: '01001-000',
          rua: 'Rua A',
          numero: '10',
          bairro: 'Centro',
          cidade: 'São Paulo',
          estado: 'SP',
        },
      },
    });
    expect(result.nextUnit.unitName).toBe('Academia Top');
    expect(result.nextUnit.zip).toBe('01001-000');
    expect(result.action).toBe('fill_empty');
  });

  it('detecta proteção por foto', () => {
    const unit = { ...baseUnit(), heroPhotoDataUrl: 'https://example.com/x.jpg' };
    expect(isUnitProtectedForMemberSync(unit, false)).toBe(true);
  });
});