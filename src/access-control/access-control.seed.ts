export type SeedModuleItem = {
  slug: string;
  label: string;
  route: string;
  sortOrder: number;
  permissionKey: string;
};

export type SeedModule = {
  slug: string;
  name: string;
  description: string;
  icon: string;
  sortOrder: number;
  items: SeedModuleItem[];
};

/** Rota interna do CRUD de agrupadores (permissão permanece em sistema.associacoes). */
export const ASSOCIACOES_CADASTRO_ROUTE = '/m/sistema/associacoes';

/** Itens de menu substituídos no seed — desativados na sync para não duplicar na sidebar. */
export const RETIRED_NAV_ITEM_SLUGS = ['cadastro-associacoes', 'movly-saude'] as const;

export const ACCESS_CONTROL_SEED: SeedModule[] = [
  {
    slug: 'operacao',
    name: 'Operação',
    description: 'Dashboard, parceiros, catálogos de modalidades e especialidades e gestão da plataforma',
    icon: 'Activity',
    sortOrder: 1,
    items: [
      {
        slug: 'dashboard',
        label: 'Dashboard',
        route: '/m/operacao/dashboard',
        sortOrder: 1,
        permissionKey: 'operacao.dashboard',
      },
      {
        slug: 'redes',
        label: 'Parceiros',
        route: '/m/operacao/redes',
        sortOrder: 2,
        permissionKey: 'operacao.redes',
      },
      {
        slug: 'modalidades',
        label: 'Modalidades',
        route: '/m/operacao/modalidades',
        sortOrder: 3,
        permissionKey: 'operacao.modalidades',
      },
      {
        slug: 'especialidades',
        label: 'Especialidades',
        route: '/m/operacao/especialidades',
        sortOrder: 4,
        permissionKey: 'operacao.especialidades',
      },
      {
        slug: 'connect',
        label: 'Planos',
        route: '/m/operacao/planos',
        sortOrder: 5,
        permissionKey: 'plataforma.connect',
      },
      {
        slug: 'usuarios',
        label: 'Usuários',
        route: '/m/operacao/usuarios',
        sortOrder: 7,
        permissionKey: 'plataforma.usuarios',
      },
      {
        slug: 'termos-parceiro',
        label: 'Documentos',
        route: '/m/operacao/documentos',
        sortOrder: 8,
        permissionKey: 'operacao.termos-parceiro',
      },
      {
        slug: 'cronograma',
        label: 'Cronograma',
        route: '/m/operacao/cronograma',
        sortOrder: 9,
        permissionKey: 'operacao.cronograma',
      },
    ],
  },
  {
    slug: 'marketing',
    name: 'Marketing',
    description: 'Campanhas, criativos e formulários de captação de leads',
    icon: 'Megaphone',
    sortOrder: 2,
    items: [
      {
        slug: 'painel',
        label: 'Painel',
        route: '/m/marketing/painel',
        sortOrder: 1,
        permissionKey: 'marketing.painel',
      },
      {
        slug: 'campanhas',
        label: 'Campanhas',
        route: '/m/marketing/campanhas',
        sortOrder: 2,
        permissionKey: 'marketing.campanhas',
      },
      {
        slug: 'formularios',
        label: 'Formulários',
        route: '/m/marketing/formularios',
        sortOrder: 3,
        permissionKey: 'marketing.formularios',
      },
      {
        slug: 'redes-sociais',
        label: 'Calendário Social',
        route: '/m/marketing/redes-sociais',
        sortOrder: 4,
        permissionKey: 'marketing.redes-sociais',
      },
    ],
  },
  {
    slug: 'corporativo',
    name: 'Corporativo',
    description: 'Empresas e gestão corporativa',
    icon: 'Building2',
    sortOrder: 3,
    items: [
      {
        slug: 'empresas',
        label: 'Empresas',
        route: '/m/corporativo/empresas',
        sortOrder: 1,
        permissionKey: 'corporativo.empresas',
      },
    ],
  },
  {
    slug: 'comercial',
    name: 'Comercial',
    description: 'Pipeline de leads e conversão em parceiros ou empresas',
    icon: 'Briefcase',
    sortOrder: 4,
    items: [
      {
        slug: 'leads',
        label: 'Funil de vendas',
        route: '/m/comercial/leads',
        sortOrder: 1,
        permissionKey: 'comercial.leads',
      },
      {
        slug: 'funis',
        label: 'Funis',
        route: '/m/comercial/funis',
        sortOrder: 2,
        permissionKey: 'comercial.funis',
      },
      {
        slug: 'whatsapp',
        label: 'Conversas WhatsApp',
        route: '/m/comercial/whatsapp',
        sortOrder: 3,
        permissionKey: 'comercial.leads',
      },
      {
        slug: 'relatorio-perdas',
        label: 'Análise comercial',
        route: '/m/comercial/relatorio-perdas',
        sortOrder: 4,
        permissionKey: 'comercial.leads',
      },
    ],
  },
  {
    slug: 'financeiro',
    name: 'Financeiro',
    description: 'Contas a pagar, receber e fluxo de caixa',
    icon: 'Wallet',
    sortOrder: 5,
    items: [
      {
        slug: 'contas-pagar',
        label: 'Contas a Pagar',
        route: '/m/financeiro/contas-pagar',
        sortOrder: 1,
        permissionKey: 'financeiro.contas-pagar',
      },
      {
        slug: 'contas-receber',
        label: 'Contas a Receber',
        route: '/m/financeiro/contas-receber',
        sortOrder: 2,
        permissionKey: 'financeiro.contas-receber',
      },
      {
        slug: 'fluxo-caixa',
        label: 'Fluxo de Caixa',
        route: '/m/financeiro/fluxo-caixa',
        sortOrder: 3,
        permissionKey: 'financeiro.fluxo-caixa',
      },
      {
        slug: 'centros-custo',
        label: 'Centros de Custo',
        route: '/m/financeiro/centros-custo',
        sortOrder: 4,
        permissionKey: 'financeiro.centros-custo',
      },
      {
        slug: 'fornecedores',
        label: 'Fornecedores',
        route: '/m/financeiro/fornecedores',
        sortOrder: 5,
        permissionKey: 'financeiro.fornecedores',
      },
      {
        slug: 'planos-conta',
        label: 'Planos de Conta',
        route: '/m/financeiro/planos-conta',
        sortOrder: 6,
        permissionKey: 'financeiro.planos-conta',
      },
    ],
  },
  {
    slug: 'atendimento',
    name: 'Atendimento',
    description: 'Chamados de suporte e acompanhamento de solicitações',
    icon: 'Headphones',
    sortOrder: 6,
    items: [
      {
        slug: 'filas',
        label: 'Filas de chamados',
        route: '/m/atendimento/filas',
        sortOrder: 1,
        permissionKey: 'atendimento.filas',
      },
      {
        slug: 'chamados',
        label: 'Chamados',
        route: '/m/atendimento/chamados',
        sortOrder: 2,
        permissionKey: 'atendimento.chamados',
      },
    ],
  },
  {
    slug: 'sistema',
    name: 'Sistema',
    description: 'Módulos, permissões e estrutura organizacional',
    icon: 'Settings',
    sortOrder: 7,
    items: [
      {
        slug: 'modulos',
        label: 'Módulos',
        route: '/m/sistema/modulos',
        sortOrder: 1,
        permissionKey: 'sistema.modulos',
      },
      {
        slug: 'grupos',
        label: 'Grupos',
        route: '/m/sistema/grupos',
        sortOrder: 2,
        permissionKey: 'sistema.grupos',
      },
      {
        slug: 'departamentos',
        label: 'Departamentos',
        route: '/m/sistema/departamentos',
        sortOrder: 3,
        permissionKey: 'sistema.departamentos',
      },
      {
        slug: 'cargos',
        label: 'Cargos',
        route: '/m/sistema/cargos',
        sortOrder: 4,
        permissionKey: 'sistema.cargos',
      },
      {
        slug: 'configuracoes',
        label: 'Configurações',
        route: '/m/sistema/configuracoes',
        sortOrder: 5,
        permissionKey: 'plataforma.configuracoes',
      },
      {
        slug: 'atualizacoes',
        label: 'Atualizações',
        route: '/m/sistema/atualizacoes',
        sortOrder: 6,
        permissionKey: 'sistema.changelog',
      },
      {
        slug: 'jobs',
        label: 'Jobs (cron)',
        route: 'https://jobs.sejamovly.com',
        sortOrder: 7,
        permissionKey: 'jobs.manage',
      },
    ],
  },
  {
    slug: 'associacao',
    name: 'Associações',
    description: 'Cadastro de agrupadores e portais de associações parceiras',
    icon: 'Users',
    sortOrder: 8,
    items: [
      {
        slug: 'associacoes',
        label: 'Cadastro',
        route: ASSOCIACOES_CADASTRO_ROUTE,
        sortOrder: 0,
        permissionKey: 'sistema.associacoes',
      },
      {
        slug: 'parceiros-acaf',
        label: 'ACAF',
        route: 'https://acaf.sejamovly.com',
        sortOrder: 1,
        permissionKey: 'associacao.acaf.parceiros',
      },
    ],
  },
];

export const ADMIN_GROUP_NAME = 'Administradores';
export const COMMERCIAL_GROUP_NAME = 'Comercial';
export const FINANCE_GROUP_NAME = 'Financeiro';
export const MARKETING_GROUP_NAME = 'Marketing';
