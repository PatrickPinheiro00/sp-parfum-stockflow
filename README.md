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
- Compras somente como registro histórico: **não abastecem insumos**
  e não geram saldo de estoque.
- Importador local de CSVs (clientes, vendas, compras, itens e estoque acabado),
  visível só para quem tem permissão `importar`. Os arquivos são
  lidos no aparelho de quem importa; nenhum dado pessoal fica no
  repositório. IDs determinísticos: reimportar não duplica.
- Permissões individuais por pessoa e módulo (tela do administrador).
- PWA instalável, com casca offline e Firestore offline.

## Estrutura

- `index.html`, `styles.css` — telas e layout verde/dourado/creme.
- `js/app.js` — autenticação, navegação, telas e importador.
- `js/kpi.js`, `js/csv.js` — cálculos e parser, testáveis isolados.
- `firebase-config.js` — configuração pública do projeto Firebase
  (a mesma do site; não é segredo, o acesso é pelas regras).
- `firestore.rules` — regras combinadas do site + StockFlow.
- `manifest.webmanifest`, `service-worker.js`, `icons/` — PWA.

## Para publicar (próxima etapa, ainda não feito)

1. Criar o repositório no GitHub e ativar o GitHub Pages.
2. No Firebase Authentication, adicionar o domínio do GitHub Pages
   aos domínios autorizados.
3. Publicar `firestore.rules` no console do Firestore (regras
   combinadas — não apagam o acesso do site).
4. Entrar como administrador e importar os CSVs da base preparada
   (`stockflow-importacao`, fora do repositório).
5. Criar contas da equipe no Authentication e os perfis em
   `stockflow_usuarios/{uid}` com as permissões de cada pessoa.
