import { isAccountDeletionProfile } from './site-public.service';

describe('isAccountDeletionProfile', () => {
  it('reconhece o perfil enviado pela página /bye-bye', () => {
    expect(isAccountDeletionProfile('Exclusão de conta (app Movly)')).toBe(true);
    expect(isAccountDeletionProfile('exclusao de conta')).toBe(true);
    expect(isAccountDeletionProfile('Quero excluir minha conta')).toBe(true);
  });

  it('não confunde perfis comerciais', () => {
    expect(isAccountDeletionProfile('RH ou gestor de uma empresa')).toBe(false);
    expect(isAccountDeletionProfile('Dono(a) de academia ou estúdio')).toBe(false);
  });
});
