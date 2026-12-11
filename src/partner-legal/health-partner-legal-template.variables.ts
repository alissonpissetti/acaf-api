/**
 * Minutas padrão do onboarding Movly Saúde (portal parceiro saúde).
 * Mesmas variáveis {{…}} da minuta fitness — edite no admin em Operação → Documentos.
 */

export const DEFAULT_HEALTH_PROFESSIONAL_CONTRACT_TITLE =
  'Contrato de parceria — profissional da saúde (Movly Saúde)';

export const DEFAULT_HEALTH_PROFESSIONAL_CONTRACT_HTML = `<h1>Contrato de parceria — profissional da saúde</h1>
<p class="legal-preamble"><strong>CONTRATADA:</strong> {{movlyLegalName}}, inscrita no CNPJ sob nº {{movlyCnpj}}, doravante "MOVLY".</p>
<p class="legal-preamble"><strong>CONTRATANTE/PROFISSIONAL:</strong> {{responsibleName}}, inscrito(a) no CPF sob nº {{responsibleCpf}}, e-mail {{responsibleEmail}}, doravante "PROFISSIONAL".</p>
<p>Quando aplicável, o PROFISSIONAL atua vinculado à clínica ou rede <strong>{{networkName}}</strong> ({{partnerTradeName}}), CNPJ {{partnerCnpj}}, com endereço de referência em {{partnerAddress}}, {{partnerCity}}/{{partnerState}}, CEP {{partnerZip}}.</p>
<p>O presente instrumento regulamenta a parceria para uso da plataforma Movly Saúde, inclusive agenda, comunicação com pacientes e serviços correlatos oferecidos pela MOVLY.</p>

<h2>Cláusula 1 — Objeto e operação</h2>
<p>1.1. A MOVLY disponibiliza ao PROFISSIONAL ferramentas de cadastro, agenda, gestão de atendimentos e integração com beneficiários, conforme funcionalidades vigentes no portal parceiro saúde.</p>
<p>1.2. O PROFISSIONAL compromete-se a manter dados cadastrais, especialidades, horários e informações exibidas aos pacientes atualizados e verídicos, respondendo pelo conteúdo clínico e administrativo de sua responsabilidade.</p>
<p>1.3. O PROFISSIONAL declara possuir habilitação legal para o exercício da profissão e registro nos conselhos competentes, quando exigido, mantendo-os regulares durante a vigência deste contrato.</p>

<h2>Cláusula 2 — Responsabilidades técnicas e éticas</h2>
<p>2.1. A relação médico–paciente ou profissional–paciente é de exclusiva responsabilidade do PROFISSIONAL, que define conduta, prescrições, encaminhamentos e registros clínicos nos termos da legislação e dos conselhos profissionais.</p>
<p>2.2. A MOVLY atua como intermediadora tecnológica e não substitui o julgamento clínico do PROFISSIONAL nem assume responsabilidade por atos profissionais.</p>

<h2>Cláusula 3 — Proteção de dados (LGPD)</h2>
<p>3.1. As partes observarão a Lei nº 13.709/2018 (LGPD) e demais normas aplicáveis à saúde e ao tratamento de dados pessoais e sensíveis.</p>
<p>3.2. O PROFISSIONAL utilizará os dados acessados na plataforma exclusivamente para finalidades relacionadas ao atendimento e à operação contratada, adotando medidas de segurança compatíveis com sua atividade.</p>

<h2>Cláusula 4 — Remuneração e repasses</h2>
<p>4.1. Sobre transações elegíveis na plataforma aplicam-se as taxas de intermediação informadas no portal e na política comercial vigente (referência: {{connectFeePercent}}% sobre operações configuradas para a rede, salvo acordo escrito distinto).</p>
<p>4.2. Repasses, prazos e meios de pagamento seguem as regras exibidas no portal parceiro e podem ser atualizados mediante comunicação prévia.</p>

<h2>Cláusula 5 — Vigência e alterações</h2>
<p>5.1. Este contrato entra em vigor na data da assinatura eletrônica abaixo ou na data de vigência da versão publicada ({{effectiveAt}}).</p>
<p>5.2. A MOVLY poderá publicar novas versões. Quando exigido no onboarding ou no portal, o PROFISSIONAL deverá manifestar novo aceite para continuar a utilização.</p>

<h2>Cláusula 6 — Disposições gerais</h2>
<p>6.1. Fica eleito o foro da comarca de São Paulo/SP, salvo disposição legal em contrário.</p>
<p>6.2. A invalidade de qualquer cláusula não afetará as demais.</p>

<h2>Assinatura</h2>
<p>Documento: {{documentTitle}} (versão {{documentVersion}}).</p>
<p>Declaro que li integralmente este contrato e concordo com seus termos.</p>
<p><strong>Nome completo do signatário:</strong> {{signedName}}</p>
<p><strong>CPF:</strong> {{signedDocument}}</p>
<p><strong>Data:</strong> {{signedAt}}</p>`;

export const DEFAULT_HEALTH_CLINIC_CONTRACT_TITLE =
  'Contrato de parceria — clínica de saúde (Movly Saúde)';

/** Rascunho inicial para gestores de clínica — ajuste e publique no admin conforme o modelo jurídico definitivo. */
export const DEFAULT_HEALTH_CLINIC_CONTRACT_HTML = `<h1>Contrato de parceria — clínica de saúde</h1>
<p class="legal-preamble"><strong>CONTRATADA:</strong> {{movlyLegalName}}, inscrita no CNPJ sob nº {{movlyCnpj}}, doravante "MOVLY".</p>
<p class="legal-preamble"><strong>CONTRATANTE/CLÍNICA:</strong> {{partnerLegalName}}, nome fantasia {{partnerTradeName}}, inscrita no CNPJ sob nº {{partnerCnpj}}, com sede em {{partnerAddress}}, {{partnerCity}}/{{partnerState}}, CEP {{partnerZip}}, doravante "CLÍNICA".</p>
<p>O presente instrumento regulamenta a parceria entre a MOVLY e a CLÍNICA para operação da rede <strong>{{networkName}}</strong> no ecossistema Movly Saúde (cadastro de unidades, profissionais, agenda e serviços correlatos).</p>

<h2>Cláusula 1 — Objeto</h2>
<p>1.1. A CLÍNICA autoriza a MOVLY a disponibilizar sua rede na plataforma, vinculando unidades e profissionais cadastrados, inclusive <strong>{{primaryUnitName}}</strong> e demais unidades sob a mesma rede.</p>
<p>1.2. A CLÍNICA designa representante com poderes para aceitar este contrato e operar o portal: <strong>{{responsibleName}}</strong> (e-mail {{responsibleEmail}}, CPF {{responsibleCpf}}).</p>

<h2>Cláusula 2 — Obrigações da clínica</h2>
<p>2.1. Manter cadastros, endereços, horários e informações institucionais atualizados, respondendo pela veracidade dos dados e pela conformidade com a legislação sanitária, profissional e de consumo.</p>
<p>2.2. Garantir que profissionais vinculados possuam habilitação e registros regulares, quando exigidos, e que a conduta clínica permaneça sob responsabilidade de cada profissional.</p>

<h2>Cláusula 3 — LGPD</h2>
<p>3.1. As partes observarão a LGPD e normas aplicáveis ao tratamento de dados de pacientes e colaboradores no âmbito da plataforma.</p>

<h2>Cláusula 4 — Remuneração</h2>
<p>4.1. Taxas de intermediação, repasses e calendários seguem as regras exibidas no portal parceiro e política comercial da MOVLY (referência de taxa: {{connectFeePercent}}%, salvo acordo escrito).</p>

<h2>Cláusula 5 — Vigência</h2>
<p>5.1. Vigência a partir da assinatura eletrônica ou da data {{effectiveAt}} da versão publicada.</p>
<p>5.2. Novas versões poderão exigir novo aceite no onboarding ou no portal.</p>

<h2>Assinatura</h2>
<p>Documento: {{documentTitle}} (versão {{documentVersion}}).</p>
<p>Declaro que li integralmente este contrato e concordo com seus termos.</p>
<p><strong>Nome completo do signatário:</strong> {{signedName}}</p>
<p><strong>CPF:</strong> {{signedDocument}}</p>
<p><strong>Data:</strong> {{signedAt}}</p>`;