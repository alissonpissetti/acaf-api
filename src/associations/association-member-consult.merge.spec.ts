import type { GymUnit } from '../partner/types';
import {
  buildMemberConsultCompareFields,
  digitsOnlyEqual,
  isUnitProtectedForMemberSync,
  memberApiContactsFromConsult,
  mergeMemberConsultIntoUnit,
  pickContactPhone,
  unitCompletedPartnerOnboarding,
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

  it('extrai telefone quando o nome vem no campo telefone (formato ACAF)', () => {
    const phone = pickContactPhone({
      encontrado: true,
      razao_social: 'X',
      nome_fantasia: 'X',
      cnpj: '78001120000109',
      status: true,
      telefones: [{ telefone: '(41) 99907-8482 (Fernando Amaral)', nome: '', cargo: '' }],
    });
    expect(phone).toBe('41999078482');
  });

  it('não protege só por foto sem acesso ao portal', () => {
    const unit = { ...baseUnit(), heroPhotoDataUrl: 'https://example.com/x.jpg' };
    expect(isUnitProtectedForMemberSync(unit, false)).toBe(false);
    expect(isUnitProtectedForMemberSync(unit, true)).toBe(true);
  });

  it('onboarding concluído quando há usuário parceiro na rede', () => {
    expect(unitCompletedPartnerOnboarding(true)).toBe(true);
    expect(unitCompletedPartnerOnboarding(false)).toBe(false);
  });

  it('CEP iguais quando só a máscara difere', () => {
    expect(digitsOnlyEqual('82520610', '82520-610')).toBe(true);
    const unit = { ...baseUnit(), zip: '82520610' };
    const fields = buildMemberConsultCompareFields(
      unit,
      {
        encontrado: true,
        razao_social: 'X',
        nome_fantasia: 'X',
        cnpj: '12345678000199',
        status: true,
        endereco: { cep: '82520-610' },
      },
      [],
      false,
    );
    expect(fields.find((f) => f.field === 'zip')?.status).toBe('match');
  });

  it('extrai lista de contatos da API', () => {
    const list = memberApiContactsFromConsult({
      encontrado: true,
      razao_social: 'X',
      nome_fantasia: 'X',
      cnpj: '12345678000199',
      status: true,
      telefones: [
        { telefone: '(41) 99900-1111', nome: 'Ana', cargo: 'Sócia', visivel_site: true },
        { telefone: '4133334444', nome: 'Recepção', cargo: '' },
      ],
    });
    expect(list).toHaveLength(2);
    expect(list[0].name).toBe('Ana');
    expect(list[0].role).toBe('Sócia');
    expect(list[0].phone).toBe('41999001111');
    expect(list[0].visibleOnSite).toBe(true);
  });

  it('telefone comparado só por dígitos na prévia', () => {
    const unit = {
      ...baseUnit(),
      acafAssociate: { ...baseUnit().acafAssociate!, contactPhone: '(41) 3233-3434' },
    };
    const fields = buildMemberConsultCompareFields(
      unit,
      {
        encontrado: true,
        razao_social: 'X',
        nome_fantasia: 'X',
        cnpj: '12345678000199',
        status: true,
        telefones: [{ telefone: '41 32333434', nome: '', cargo: '' }],
      },
      [],
      false,
    );
    const phone = fields.find((f) => f.field === 'acafAssociate.contactPhone');
    expect(phone?.status).toBe('match');
    expect(fields.some((f) => f.field === 'api.telefones')).toBe(false);
  });
});