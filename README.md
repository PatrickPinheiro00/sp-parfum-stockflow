# SP Parfum StockFlow

Sistema de gestão da SP Parfum. PWA mobile-first publicado via GitHub
Pages, com Firebase (Auth + Firestore) para login restrito, permissões
individuais, dados e sincronização offline.

## O que esta versão faz

- Login restrito (Google ou e-mail/senha). Só entra quem tiver perfil
  ativo em `stockflow_usuarios` ou for o administrador.
- Dashboard com os KPIs fechados que já têm dados: faturamento anual
  mês a mês, recebido, nº de vendas e ticket médio, a receber de
  clientes, clientes novos e taxa de recompra, descontos de compras
  e ranking de mais vendidos. KPIs sem fonte ainda (lucro, estoque,
  giro, perdas, canal/tipo, forma de pagamento) aparecem como
  "aguardando dados", nunca como zero.
- Clientes, vendas (com situação e status de pagamento, busca e
  filtros), estoque acabado importado do Base44 e financeiro
  (recebido, a receber, saldos abertos).
- Compras importadas somente como registro histórico: **não abastecem
  insumos**. Compras novas pelo formulário são operacionais, com
  recebimento total abastecendo os insumos.
- Fluxo operacional completo compra → produção → lote âmbar (maceração
  perfume 15 dias, demais 0, editável; envasar antes avisa e pede
  confirmação) → envasamento com custo real do lote → estoque acabado
  → venda com baixa na confirmação (canal/tipo separados, Pix/dinheiro/
  prazo) e cancelamento com estorno de estoque e financeiro.
  Frete entra rateado no custo do insumo; desconto não reduz custo e
  vira lançamento financeiro rastreável. Cada etapa grava
  movimentações e auditoria.
- Importador local de CSVs (clientes, vendas, compras, itens e estoque acabado),
  visível só para quem tem permissão `importar`. Os arquivos são
  lidos no aparelho de quem importa; nenhum dado pessoal fica no
  repositório. IDs determinísticos: reimportar não duplica.
- Revendedores: cadastro com limite de crédito, transferência
  consignado (débito só no acerto, com devolução) / cartão / prazo
  (venda + conta a receber), estoque em poder do revendedor, acerto
  e saldo devedor. Coleções `stockflow_revendedores` e
  `stockflow_transferencias_revendedor`.
- Despesas e perdas com formulário e categorias no Financeiro,
  refletindo no lucro líquido; perda de produto baixa o estoque
  acabado pelo custo.
- CRM na tela Clientes: histórico, lembrete de recompra pela média
  do cliente (ou 45 dias) e registro de pós-venda/contatos
  (`stockflow_crm`).
- Backup e exportação: CSV (Excel) por coleção, backup JSON completo
  e relatório do ano para imprimir/salvar em PDF.
- Indicador offline/pendente de sincronização no topo.
- Permissões individuais por pessoa e módulo (tela do administrador).
- PWA instalável, com casca offline e Firestore offline.

## Estrutura

- `index.html`, `styles.css` — telas e layout verde/dourado/creme.
- `js/app.js` — autenticação, navegação, telas e importador.
- `js/kpi.js`, `js/csv.js` — cálculos e parser, testáveis isolados.
- `js/fluxo.js` — lógica pura do fluxo compra→venda.
- `js/gestao.js` — revendedores, despesas/perdas, CRM e exportação.
- `tests/fluxo.test.mjs`, `tests/gestao.test.mjs` — percursos:
  `node --test tests/fluxo.test.mjs tests/gestao.test.mjs`.
- `firebase-config.js` — configuração pública do projeto Firebase
  (a mesma do site; não é segredo, o acesso é pelas regras).
- `firestore.rules` — regras combinadas do site + StockFlow.
- `manifest.webmanifest`, `service-worker.js`, `icons/` — PWA.

## Publicação

- Repositório: `PatrickPinheiro00/sp-parfum-stockflow`.
- GitHub Pages: https://patrickpinheiro00.github.io/sp-parfum-stockflow/
- O domínio `patrickpinheiro00.github.io` já estava autorizado no
  Firebase Authentication.
- `firestore.rules` combinadas publicadas em 2026-12-07; as coleções
  novas (revendedores, transferências e CRM) precisam da republicação
  das regras no Firebase Console para gravar.
- Dados entram pelo importador local, fora do repositório.
- Contas da equipe: criar no Authentication e perfis em
  `stockflow_usuarios/{uid}` com as permissões de cada pessoa.

- Importação inicial concluída em 2026-12-07: 197 clientes, 823 vendas, 73 compras, 648 itens de compra e 217 linhas de estoque acabado (396 unidades).
