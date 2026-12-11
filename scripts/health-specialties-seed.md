# Seed do catálogo de especialidades (movly.saúde)

O admin **Operação → Especialidades · Saúde** (`/m/operacao/especialidades`) usa `GET /api/admin/modalities?catalog=health`.

Cadastre via UI ou:

```bash
curl -X POST "$API/api/admin/modalities" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Nutrição","catalog":"health"}'
```

Sugestões iniciais: Nutrição, Psicologia, Personal Trainer, Fisioterapia, Medicina, Enfermagem, Fonoaudiologia.

Menu lateral: itens definidos em `src/access-control/access-control.seed.ts` (reinicie a API para sincronizar).