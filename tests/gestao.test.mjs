// Revendedores, despesas/perdas, CRM e exportação. Dados fictícios.
import test from "node:test";
import assert from "node:assert/strict";
import {
  cadastrarRevendedor, transferirParaRevendedor, devolverDeRevendedor,
  acertarRevendedor, registrarDespesaPerda, historicoCliente,
  lembreteRecompra, registrarContatoCRM, gerarCSV, backupJSON,
} from "../js/gestao.js";
import { computeKPIs } from "../js/kpi.js";

const perto = (a, b) => assert.ok(Math.abs(a - b) < 0.005, `${a} != ${b}`);
function base() {
  return {
    revendedores: [], transferencias: [], crm: [], vendas: [],
    financeiro: [], movimentacoes: [], auditoria: [],
    estoqueAcabado: [{ id: "ACAB-1", tipo: "perfume", produto: "Perfume Teste",
      frasco: "50ml", quantidade: 20, custoUnitario: 10, precoVenda: 50,
      valorCustoTotal: 200, valorVendaTotal: 1000, status: "disponivel" }],
  };
}
function comRevendedor(limite = 0) {
  return cadastrarRevendedor(base(), {
    id: "REV-1", nome: "Revendedora Teste", limiteCredito: limite,
    data: "2026-01-01",
  }).estado;
}

test("consignado: transfere sem débito, devolve e acerta gerando venda", () => {
  let e = comRevendedor();
  let r = transferirParaRevendedor(e, {
    revendedorId: "REV-1", estoqueAcabadoId: "ACAB-1", quantidade: 10,
    modalidade: "consignado", data: "2026-01-02",
  });
  e = r.estado;
  assert.equal(e.estoqueAcabado[0].quantidade, 10);
  assert.equal(r.revendedor.unidadesEmPoder, 10);
  perto(r.revendedor.saldoDevedor, 0);
  assert.equal(e.vendas.length, 0);

  r = devolverDeRevendedor(e, { revendedorId: "REV-1",
    estoqueAcabadoId: "ACAB-1", quantidade: 4, data: "2026-01-10" });
  e = r.estado;
  assert.equal(e.estoqueAcabado[0].quantidade, 14);
  assert.equal(r.revendedor.unidadesEmPoder, 6);

  r = acertarRevendedor(e, { revendedorId: "REV-1",
    estoqueAcabadoId: "ACAB-1", quantidade: 6, formaPagamento: "pix",
    data: "2026-01-15" });
  e = r.estado;
  assert.equal(r.revendedor.unidadesEmPoder, 0);
  perto(r.venda.precoVenda, 300);
  perto(r.venda.lucroBruto, 240);
  assert.ok(e.financeiro.some((f) => f.tipo === "recebimento_revendedor"));
  assert.ok(r.documentos.some((d) => d.colecao === "stockflow_revendedores"));
});

test("prazo/cartão: venda e saldo na transferência, pagamento baixa saldo", () => {
  let e = comRevendedor(1000);
  let r = transferirParaRevendedor(e, {
    revendedorId: "REV-1", estoqueAcabadoId: "ACAB-1", quantidade: 5,
    modalidade: "prazo", vencimento: "2026-02-01", data: "2026-01-02",
  });
  e = r.estado;
  perto(r.revendedor.saldoDevedor, 250);
  perto(r.venda.saldo, 250);
  assert.throws(() => devolverDeRevendedor(e, { revendedorId: "REV-1",
    estoqueAcabadoId: "ACAB-1", quantidade: 1, data: "2026-01-03" }), /consignado/);
  r = acertarRevendedor(e, { revendedorId: "REV-1",
    estoqueAcabadoId: "ACAB-1", quantidade: 5, formaPagamento: "dinheiro",
    data: "2026-01-20" });
  perto(r.revendedor.saldoDevedor, 0);
  assert.equal(r.estado.financeiro.find(
    (f) => f.tipo === "conta_receber_revendedor").status, "recebido");
  // Limite de crédito bloqueia.
  assert.throws(() => transferirParaRevendedor(comRevendedor(100), {
    revendedorId: "REV-1", estoqueAcabadoId: "ACAB-1", quantidade: 5,
    modalidade: "cartao", vencimento: "2026-02-01", data: "2026-01-02",
  }), /limite/);
});

test("despesa e perda refletem nos KPIs; perda baixa estoque pelo custo", () => {
  let e = base();
  e.vendas.push({ id: "V1", data: "2026-01-05", cliente: "C",
    essenciaProduto: "Perfume Teste", precoVenda: 500, entradaCaixa: 500,
    saldo: 0, custoItens: 100, quantidade: 10 });
  let r = registrarDespesaPerda(e, { tipo: "despesa", categoria: "anúncios",
    descricao: "Anúncio teste", valor: 80, data: "2026-01-06", status: "pago" });
  e = r.estado;
  r = registrarDespesaPerda(e, { tipo: "perda", categoria: "avaria",
    descricao: "Frasco quebrado", estoqueAcabadoId: "ACAB-1", quantidade: 2,
    data: "2026-01-07" });
  e = r.estado;
  perto(r.lancamento.valor, 20);
  assert.equal(e.estoqueAcabado[0].quantidade, 18);
  const k = computeKPIs(e, 2026);
  perto(k.despesasAno, 80); perto(k.perdasAno, 20);
  perto(k.lucroLiquido, 300);
  assert.throws(() => registrarDespesaPerda(e, { tipo: "despesa",
    categoria: "avaria", descricao: "x", valor: 1, data: "2026-01-08" }),
    /Categoria/);
});

test("CRM: média de recompra, sem recompra só conta dias e pós-venda", () => {
  const vendas = [
    { cliente: "Ana", data: "2026-01-01", precoVenda: 50, saldo: 0 },
    { cliente: "Ana", data: "2026-01-31", precoVenda: 50, saldo: 0 },
    { cliente: "Ana", data: "2026-03-02", precoVenda: 50, saldo: 10 },
    { cliente: "Bia", data: "2026-03-01", precoVenda: 50, saldo: 0 },
  ];
  assert.equal(historicoCliente(vendas, { nome: "Ana" }).length, 3);
  const ana = lembreteRecompra(vendas, { nome: "Ana" }, "2026-03-20");
  assert.equal(ana.mediaDias, 30);
  assert.equal(ana.proximaRecompra, "2026-04-01");
  assert.equal(ana.status, "futuro");
  assert.equal(ana.diasDesdeUltimaCompra, 18);
  const bia = lembreteRecompra(vendas, { nome: "Bia" }, "2026-05-01");
  assert.equal(bia.mediaDias, null);
  assert.equal(bia.diasDesdeUltimaCompra, 61);
  assert.equal(bia.proximaRecompra, null);
  assert.equal(bia.status, "sem_recompra");
  const r = registrarContatoCRM(base(), { cliente: "Ana", tipo: "pos-venda",
    data: "2026-03-05", observacao: "Gostou", proximoContato: "2026-04-01" });
  assert.equal(r.estado.crm.length, 1);
  assert.ok(r.documentos.some((d) => d.colecao === "stockflow_crm"));
});

test("CRM: top 3 do cliente e dias da última compra", () => {
  const vendas = [
    { cliente: "Ana", data: "2026-01-01", essenciaProduto: "Asad", quantidade: 2, precoVenda: 100 },
    { cliente: "Ana", data: "2026-01-20", essenciaProduto: "ASAD", precoVenda: 50 },
    { cliente: "Ana", data: "2026-02-10", essenciaProduto: "Yara", precoVenda: 50 },
    { cliente: "Ana", data: "2026-02-10", essenciaProduto: "Yara", precoVenda: 50 },
    { cliente: "Ana", data: "2026-03-01", essenciaProduto: "Khamrah", precoVenda: 95 },
    { cliente: "Ana", data: "2026-03-01", essenciaProduto: "Sabah Al Ward", precoVenda: 50 },
    { cliente: "Ana", data: "2026-03-05", essenciaProduto: "Cancelado", precoVenda: 50, status: "cancelada" },
  ];
  const r = lembreteRecompra(vendas, { nome: "Ana" }, "2026-03-11");
  assert.equal(r.diasDesdeUltimaCompra, 10);
  assert.deepEqual(r.top3.map((t) => [t.produto, t.quantidade]),
    [["Asad", 3], ["Yara", 2], ["Khamrah", 1]]);
});

test("exportação CSV com escape e backup JSON", () => {
  const csv = gerarCSV([{ nome: "Ana; Maria", valor: 10 }, { nome: 'Bia "B"', valor: 5 }],
    ["nome", "valor"]);
  assert.match(csv, /"Ana; Maria";10/);
  assert.match(csv, /"Bia ""B""";5/);
  const backup = JSON.parse(backupJSON({ vendas: [1] }, "2026-01-01T00:00:00Z"));
  assert.equal(backup.dados.vendas.length, 1);
});

test("lotes separados, baixa FIFO, lucro realizado/potencial e amostra", async () => {
  const { registrarAmostraRevendedor, resumoRevendedor, lotesRevendedor } =
    await import("../js/gestao.js");
  let e = comRevendedor();
  // Dois lotes consignados do mesmo produto, preços diferentes.
  e = transferirParaRevendedor(e, { revendedorId: "REV-1",
    estoqueAcabadoId: "ACAB-1", quantidade: 4, modalidade: "consignado",
    precoUnitario: 40, data: "2026-01-02" }).estado;
  e = transferirParaRevendedor(e, { revendedorId: "REV-1",
    estoqueAcabadoId: "ACAB-1", quantidade: 4, modalidade: "consignado",
    precoUnitario: 45, data: "2026-01-05" }).estado;
  let rev = e.revendedores[0];
  assert.equal(lotesRevendedor(rev).length, 2);
  assert.equal(rev.unidadesEmPoder, 8);
  let resumo = resumoRevendedor(rev, e.vendas);
  perto(resumo.lucroRealizado, 0);
  perto(resumo.lucroPotencialEmPoder, 4 * 30 + 4 * 35);
  // Baixa de 5 por produto: FIFO (4 do lote antigo a 40 + 1 do novo a 45).
  const r = acertarRevendedor(e, { revendedorId: "REV-1",
    estoqueAcabadoId: "ACAB-1", quantidade: 5, formaPagamento: "pix",
    data: "2026-01-10" });
  e = r.estado; rev = r.revendedor;
  perto(r.venda.precoVenda, 205);
  perto(r.venda.lucroBruto, 155);
  assert.equal(lotesRevendedor(rev).length, 1);
  assert.equal(lotesRevendedor(rev)[0].quantidade, 3);
  resumo = resumoRevendedor(rev, e.vendas);
  perto(resumo.lucroRealizado, 155);
  perto(resumo.lucroPotencialEmPoder, 105);
  assert.equal(resumo.lucroPorProduto[0].produto, "Perfume Teste");
  // Devolução do restante volta ao acabado com motivo no histórico.
  const d = devolverDeRevendedor(e, { revendedorId: "REV-1",
    estoqueAcabadoId: "ACAB-1", quantidade: 3, data: "2026-01-12",
    motivo: "não girou" });
  e = d.estado;
  assert.equal(e.estoqueAcabado[0].quantidade, 15);
  assert.equal(d.devolucao.motivo, "não girou");
  // Amostra: entrega e desfaz sem baixar estoque.
  let a = registrarAmostraRevendedor(e, { revendedorId: "REV-1",
    produto: "Asad", data: "2026-01-13" });
  e = a.estado;
  assert.equal(a.revendedor.amostras.length, 1);
  assert.equal(a.revendedor.amostras[0].dataEntrega, "2026-01-13");
  assert.equal(e.estoqueAcabado[0].quantidade, 15);
  a = registrarAmostraRevendedor(e, { revendedorId: "REV-1",
    produto: "Asad", data: "2026-01-14", acao: "desfazer" });
  assert.equal(a.revendedor.amostras.length, 0);
});

test("migração: estoqueEmPoder antigo vira lote sem perda", async () => {
  const { lotesRevendedor, resumoRevendedor } = await import("../js/gestao.js");
  const rev = { id: "REV-9", nome: "Antigo", dataCadastro: "2025-12-01",
    saldoDevedor: 0, estoqueEmPoder: [{ estoqueAcabadoId: "ACAB-1",
      produto: "Perfume Teste", tipo: "perfume", frasco: "50ml",
      quantidade: 3, custoUnitario: 10, precoTransferencia: 40,
      modalidade: "consignado" }] };
  const lotes = lotesRevendedor(rev);
  assert.equal(lotes.length, 1);
  assert.equal(lotes[0].dataEntrada, "2025-12-01");
  perto(resumoRevendedor(rev, []).lucroPotencialEmPoder, 90);
});

test("importação Base44: revendedor entra com lotes em poder e saldo", async () => {
  const { montarImportacaoRevendedores } = await import("../js/gestao.js");
  const revs = montarImportacaoRevendedores(
    [{ id: "REV-BASE44-x", nome: "X", saldoDevedor: 190, ativo: true }],
    [
      { id: "TRF-1", revendedorId: "REV-BASE44-x", data: "2026-12-03",
        produto: "HER CODE", tipoProduto: "Perfume", frasco: "50ml",
        estoqueAcabadoId: "perfume-her-code-50ml", quantidade: 1,
        precoUnitario: 40, custoUnitario: 16, modalidade: "prazo",
        vencimento: "2027-01-02", emPoder: true },
      { id: "TRF-2", revendedorId: "REV-BASE44-x", data: "2026-12-03",
        produto: "HER CODE", tipoProduto: "Perfume", frasco: "50ml",
        estoqueAcabadoId: "perfume-her-code-50ml", quantidade: 1,
        precoUnitario: 40, custoUnitario: 16, modalidade: "prazo",
        vencimento: "2027-01-02", emPoder: false },
    ]);
  assert.equal(revs[0].lotes.length, 1);
  assert.equal(revs[0].unidadesEmPoder, 1);
  perto(revs[0].valorEmPoder, 40);
  perto(revs[0].saldoDevedor, 190);
  assert.equal(revs[0].lotes[0].vencimento, "2027-01-02");
});

test("devolução sem item no acabado cria o destino e retorna", () => {
  const estado = base();
  estado.revendedores = [{ id: "REV-7", nome: "Importado", ativo: true,
    saldoDevedor: 0, amostras: [], lotes: [{ id: "LOTE-1",
      dataEntrada: "2026-10-16", estoqueAcabadoId: "perfume-hero-50ml",
      produto: "Hero", tipo: "Perfume", frasco: "50ml",
      quantidadeInicial: 2, quantidade: 2, custoUnitario: 16,
      precoTransferencia: 40, modalidade: "consignado" }] }];
  const d = devolverDeRevendedor(estado, { revendedorId: "REV-7",
    estoqueAcabadoId: "perfume-hero-50ml", quantidade: 2,
    data: "2026-12-10" });
  const item = d.estado.estoqueAcabado.find((i) => i.id === "perfume-hero-50ml");
  assert.ok(item);
  assert.equal(item.produto, "Hero");
  assert.equal(item.quantidade, 2);
  perto(item.valorCustoTotal, 32);
  assert.equal(item.status, "disponivel");
});
