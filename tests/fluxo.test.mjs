// Teste de TODOS os percursos do fluxo compra → venda.
// Rodar: node --test tests/fluxo.test.mjs   (na pasta do app)
// Sem dados reais: tudo aqui é fictício e descartável.

import test from "node:test";
import assert from "node:assert/strict";
import {
  estadoVazio, parseItensCompra, parseQuantidadesInsumos,
  registrarCompraOperacional, registrarProducao, registrarEnvasamento,
  registrarVendaOperacional, cancelarVendaOperacional,
} from "../js/fluxo.js";
import { computeKPIs } from "../js/kpi.js";

const perto = (a, b, msg) =>
  assert.ok(Math.abs(a - b) < 0.005, `${msg || "valor"}: ${a} != ${b}`);
const somaInsumos = (e) => e.insumos.reduce((s, i) => s + i.valorEstoque, 0);
const insumo = (e, nome) => e.insumos.find((i) => i.nome === nome);

// Compra base: produção + envase, frete e desconto.
// Itens: essência 100ml R$100; base 1000ml R$50; frasco 10un R$20;
// válvula 10un R$10. Total itens R$180, qtd total 1120.
// Frete R$11,20 => R$0,01 por unidade. Desconto R$18.
function compraBase(pagamento = "pix", extra = {}) {
  return registrarCompraOperacional(estadoVazio(), {
    id: "COMP-TESTE", fornecedor: "Fornecedor Teste", data: "2026-01-05",
    pagamento, frete: 11.20, desconto: 18,
    itens: [
      "Essência Teste;producao;ml;100;100",
      "Base Perfume;producao;ml;1000;50",
      "Frasco 50ml;envase;un;10;20",
      "Válvula;envase;un;10;10",
    ].join("\n"),
    ...extra,
  });
}

test("parsers dos textareas", () => {
  const itens = parseItensCompra("Essência;producao;ml;100;99,90\nFrasco;envase;un;10;20");
  assert.equal(itens.length, 2);
  perto(itens[0].valorTotal, 99.90);
  assert.deepEqual(parseQuantidadesInsumos("Base;0,5"), [{ nome: "Base", quantidade: 0.5 }]);
  assert.throws(() => parseItensCompra("Essência;outra;ml;1;1"), /etapa/);
  assert.throws(() => parseQuantidadesInsumos("Base"), /nome;quantidade/);
});

for (const pagamento of ["pix", "dinheiro"]) {
  test(`compra ${pagamento} com frete+desconto abastece insumos e paga no ato`, () => {
    const { estado, compra, documentos } = compraBase(pagamento);
    // Custo dos insumos = itens + frete (desconto NÃO reduz custo).
    perto(somaInsumos(estado), 191.20, "valor em insumos");
    perto(compra.totalAPagar, 173.20, "total a pagar"); // 180 + 11,20 - 18
    assert.equal(compra.abasteceuEstoqueInsumos, true);
    // Frete rateado por quantidade: essência 100un => +R$1,00.
    perto(insumo(estado, "Essência Teste").valorEstoque, 101);
    perto(insumo(estado, "Frasco 50ml").valorEstoque, 20.10);
    const pag = estado.financeiro.find((f) => f.tipo === "pagamento_compra");
    assert.equal(pag.status, "pago");
    assert.equal(pag.formaPagamento, pagamento);
    perto(pag.valor, 173.20);
    const desc = estado.financeiro.find((f) => f.tipo === "desconto_obtido");
    perto(desc.valor, 18);
    assert.equal(desc.compraId, "COMP-TESTE");
    assert.equal(desc.fornecedor, "Fornecedor Teste");
    assert.ok(desc.percentual > 0);
    assert.equal(estado.movimentacoes.filter((m) => m.tipo === "entrada_insumo_compra").length, 4);
    assert.ok(documentos.some((d) => d.colecao === "stockflow_insumos"));
    assert.ok(documentos.some((d) => d.colecao === "stockflow_financeiro"));
    assert.ok(estado.auditoria.some((a) => a.acao === "compra_operacional"));
  });
}

test("compra cartão gera conta a pagar com vencimento e exige vencimento", () => {
  const { estado } = compraBase("cartão", { vencimento: "2026-02-10" });
  const conta = estado.financeiro.find((f) => f.tipo === "conta_pagar");
  assert.equal(conta.status, "aberta");
  assert.equal(conta.vencimento, "2026-02-10");
  perto(conta.valor, 173.20);
  perto(somaInsumos(estado), 191.20);
  assert.throws(() => compraBase("cartao"), /vencimento/);
});

test("produção de perfume: baixa insumos, custo real e maceração de 15 dias", () => {
  const { estado: e1 } = compraBase();
  const { estado, lote } = registrarProducao(e1, {
    id: "AMB-TESTE", produto: "Perfume Teste", tipo: "perfume",
    data: "2026-01-06", volume: 0.5,
    insumos: "Essência Teste;50\nBase Perfume;450",
  });
  // Custo: 50ml essência a 1,01 = 50,50; 450ml base a 0,06 = 27,00.
  perto(lote.custoTotal, 77.50, "custo do lote");
  perto(lote.custoPorVolume, 155);
  assert.equal(lote.diasMaceracao, 15);
  assert.equal(lote.dataLiberacao, "2026-01-21");
  assert.equal(lote.status, "macerando");
  perto(insumo(estado, "Essência Teste").quantidade, 50);
  perto(insumo(estado, "Base Perfume").quantidade, 550);
  // Conservação: insumos restantes + lote = compra (191,20).
  perto(somaInsumos(estado) + lote.custoTotal, 191.20, "conservação compra→produção");
  assert.ok(estado.movimentacoes.some((m) => m.tipo === "entrada_lote_ambar"));
});

test("produção sem maceração (body splash) libera de imediato; dias editáveis", () => {
  const { estado: e1 } = compraBase();
  const { lote } = registrarProducao(e1, {
    produto: "Splash Teste", tipo: "body splash", data: "2026-01-06",
    volume: 0.2, insumos: "Base Perfume;200",
  });
  assert.equal(lote.diasMaceracao, 0);
  assert.equal(lote.dataLiberacao, "2026-01-06");
  assert.equal(lote.status, "liberado");
  const { lote: editado } = registrarProducao(e1, {
    produto: "Perfume Teste", tipo: "perfume", data: "2026-01-06",
    volume: 0.2, diasMaceracao: 7, insumos: "Base Perfume;200",
  });
  assert.equal(editado.dataLiberacao, "2026-01-13");
});

test("saldo insuficiente bloqueia produção e envasamento sem baixar nada", () => {
  const { estado: e1 } = compraBase();
  assert.throws(() => registrarProducao(e1, {
    produto: "X", tipo: "perfume", data: "2026-01-06", volume: 1,
    insumos: "Essência Teste;101",
  }), (e) => e.codigo === "SALDO_INSUFICIENTE");
  // Estado original intacto (função pura).
  perto(insumo(e1, "Essência Teste").quantidade, 100);

  const { estado: e2, lote } = registrarProducao(e1, {
    produto: "Perfume Teste", tipo: "perfume", data: "2026-01-06",
    volume: 0.5, insumos: "Essência Teste;50\nBase Perfume;450",
  });
  assert.throws(() => registrarEnvasamento(e2, {
    loteAmbarId: lote.id, data: "2026-01-21", volumeUsado: 0.5,
    unidades: 10, frasco: "50ml", precoVenda: 70,
    insumos: "Frasco 50ml;11\nVálvula;10",
  }), (e) => e.codigo === "SALDO_INSUFICIENTE");
  assert.throws(() => registrarEnvasamento(e2, {
    loteAmbarId: lote.id, data: "2026-01-21", volumeUsado: 0.6,
    unidades: 10, frasco: "50ml", precoVenda: 70,
    insumos: "Frasco 50ml;10\nVálvula;10",
  }), (e) => e.codigo === "SALDO_INSUFICIENTE");
});

// Percurso completo até o estoque acabado (envase após liberação).
function ateEstoqueAcabado() {
  const { estado: e1 } = compraBase();
  const { estado: e2, lote } = registrarProducao(e1, {
    id: "AMB-TESTE", produto: "Perfume Teste", tipo: "perfume",
    data: "2026-01-06", volume: 0.5,
    insumos: "Essência Teste;50\nBase Perfume;450",
  });
  return registrarEnvasamento(e2, {
    id: "ENV-TESTE", loteAmbarId: lote.id, data: "2026-01-21",
    volumeUsado: 0.5, unidades: 10, frasco: "50ml", precoVenda: 70,
    insumos: "Frasco 50ml;10\nVálvula;10",
  });
}

test("envasamento após liberação: custo unitário real e entrada no acabado", () => {
  const { estado, envasamento, estoqueAcabado } = ateEstoqueAcabado();
  // Âmbar 77,50 + envase (20,10 + 10,10) = 107,70; /10 = 10,77.
  perto(envasamento.custoAmbar, 77.50);
  perto(envasamento.custoEnvase, 30.20);
  perto(estoqueAcabado.custoUnitario, 10.77);
  assert.equal(estoqueAcabado.quantidade, 10);
  assert.equal(estoqueAcabado.loteAmbarId, "AMB-TESTE");
  const lote = estado.lotesAmbar[0];
  assert.equal(lote.volumeDisponivel, 0);
  assert.equal(lote.status, "esgotado");
  // Conservação total: insumos restantes + acabado = compra.
  perto(somaInsumos(estado) + estoqueAcabado.valorCustoTotal, 191.20,
    "conservação compra→acabado");
});

test("envasar antes da liberação exige confirmação e registra a confirmação", () => {
  const { estado: e1 } = compraBase();
  const { estado: e2, lote } = registrarProducao(e1, {
    produto: "Perfume Teste", tipo: "perfume", data: "2026-01-06",
    volume: 0.5, insumos: "Essência Teste;50\nBase Perfume;450",
  });
  const pedido = {
    loteAmbarId: lote.id, data: "2026-01-10", volumeUsado: 0.5,
    unidades: 10, frasco: "50ml", precoVenda: 70,
    insumos: "Frasco 50ml;10\nVálvula;10",
  };
  assert.throws(() => registrarEnvasamento(e2, pedido),
    (e) => e.codigo === "ANTES_DA_LIBERACAO" && e.dataLiberacao === "2026-01-21");
  const { estado, envasamento } = registrarEnvasamento(e2,
    { ...pedido, confirmouAntesLiberacao: true });
  assert.equal(envasamento.antesDaLiberacao, true);
  assert.equal(estado.lotesAmbar[0].confirmacoesAntesLiberacao.length, 1);
  assert.ok(estado.auditoria.some((a) =>
    a.acao === "envasamento" && a.confirmouAntesLiberacao));
});

for (const formaPagamento of ["pix", "dinheiro"]) {
  test(`venda ${formaPagamento}: baixa direta, custo, lucro e recebimento`, () => {
    const { estado: e1, estoqueAcabado } = ateEstoqueAcabado();
    const { estado, venda, lancamento } = registrarVendaOperacional(e1, {
      id: "VEN-TESTE", data: "2026-01-22", cliente: "Cliente Teste",
      estoqueAcabadoId: estoqueAcabado.id, quantidade: 3, precoUnitario: 70,
      canal: "WhatsApp", tipoVenda: "recompra", formaPagamento,
    });
    perto(venda.precoVenda, 210);
    perto(venda.custoItens, 32.31);
    perto(venda.lucroBruto, 177.69);
    perto(venda.entradaCaixa, 210);
    assert.equal(venda.saldo, 0);
    assert.equal(estado.estoqueAcabado[0].quantidade, 7);
    perto(estado.estoqueAcabado[0].valorCustoTotal, 75.39);
    assert.equal(lancamento.tipo, "recebimento_venda");
    assert.equal(lancamento.status, "recebido");
    assert.ok(estado.movimentacoes.some((m) => m.tipo === "saida_estoque_acabado_venda"));
  });
}

test("venda a prazo: conta a receber, cobrança preparada e vencimento obrigatório", () => {
  const { estado: e1, estoqueAcabado } = ateEstoqueAcabado();
  const base = {
    data: "2026-01-22", cliente: "Cliente Teste",
    estoqueAcabadoId: estoqueAcabado.id, quantidade: 2, precoUnitario: 70,
    canal: "Presencial", tipoVenda: "ativa", formaPagamento: "prazo",
  };
  assert.throws(() => registrarVendaOperacional(e1, base), /vencimento/);
  const { estado, venda, lancamento } = registrarVendaOperacional(e1,
    { ...base, vencimento: "2026-02-21" });
  perto(venda.saldo, 140);
  assert.equal(venda.entradaCaixa, 0);
  assert.equal(venda.statusPagamento, "Pendente");
  assert.equal(lancamento.tipo, "conta_receber");
  assert.equal(lancamento.cobrancaPreparada, true);
  assert.match(lancamento.textoCobranca, /Cliente Teste/);
  assert.equal(estado.estoqueAcabado[0].quantidade, 8);
});

test("venda sem saldo, canal ou tipo inválidos bloqueiam", () => {
  const { estado: e1, estoqueAcabado } = ateEstoqueAcabado();
  const base = {
    data: "2026-01-22", cliente: "Cliente Teste",
    estoqueAcabadoId: estoqueAcabado.id, quantidade: 1, precoUnitario: 70,
    canal: "Instagram", tipoVenda: "receptiva", formaPagamento: "pix",
  };
  assert.throws(() => registrarVendaOperacional(e1, { ...base, quantidade: 11 }),
    (e) => e.codigo === "SALDO_INSUFICIENTE");
  assert.throws(() => registrarVendaOperacional(e1, { ...base, canal: "Loja" }), /Canal/);
  assert.throws(() => registrarVendaOperacional(e1, { ...base, tipoVenda: "oferecendo" }), /Tipo/);
});

test("cancelamento estorna estoque e financeiro sem apagar histórico", () => {
  const { estado: e1, estoqueAcabado } = ateEstoqueAcabado();
  const { estado: e2, venda } = registrarVendaOperacional(e1, {
    id: "VEN-CANCELA", data: "2026-01-22", cliente: "Cliente Teste",
    estoqueAcabadoId: estoqueAcabado.id, quantidade: 4, precoUnitario: 70,
    canal: "Facebook", tipoVenda: "ativa", formaPagamento: "prazo",
    vencimento: "2026-02-21",
  });
  const { estado, venda: cancelada } = cancelarVendaOperacional(e2, {
    vendaId: venda.id, data: "2026-01-23", motivo: "teste",
  });
  assert.equal(cancelada.status, "cancelada");
  assert.equal(cancelada.saldo, 0);
  perto(cancelada.valoresOriginais.precoVenda, 280);
  assert.equal(estado.estoqueAcabado[0].quantidade, 10);
  perto(estado.estoqueAcabado[0].valorCustoTotal, 107.70);
  const original = estado.financeiro.find((f) => f.tipo === "conta_receber");
  assert.equal(original.status, "cancelado");
  const estorno = estado.financeiro.find((f) => f.tipo === "estorno_conta_receber");
  perto(estorno.valor, -280);
  assert.ok(estado.movimentacoes.some((m) => m.tipo === "entrada_estoque_acabado_estorno"));
  assert.throws(() => cancelarVendaOperacional(estado,
    { vendaId: venda.id, data: "2026-01-24" }), /já cancelada/);
});

test("KPIs: insumos reais, lucro das vendas com custo e canceladas fora", () => {
  const { estado: e1, estoqueAcabado } = ateEstoqueAcabado();
  const { estado: e2 } = registrarVendaOperacional(e1, {
    id: "VEN-KPI", data: "2026-01-22", cliente: "Cliente Teste",
    estoqueAcabadoId: estoqueAcabado.id, quantidade: 3, precoUnitario: 70,
    canal: "Boca a boca", tipoVenda: "receptiva", formaPagamento: "pix",
  });
  const { estado: e3, venda: v2 } = registrarVendaOperacional(e2, {
    id: "VEN-KPI-2", data: "2026-01-22", cliente: "Cliente Teste",
    estoqueAcabadoId: estoqueAcabado.id, quantidade: 1, precoUnitario: 70,
    canal: "Presencial", tipoVenda: "ativa", formaPagamento: "dinheiro",
  });
  const { estado } = cancelarVendaOperacional(e3,
    { vendaId: v2.id, data: "2026-01-23" });
  const k = computeKPIs(estado, 2026);
  perto(k.faturamento, 210, "faturamento sem a cancelada");
  perto(k.recebido, 210);
  perto(k.lucroBruto, 177.69);
  perto(k.lucroLiquido, 177.69, "sem despesas/perdas, líquido = bruto");
  perto(k.despesasAno, 0);
  perto(k.perdasAno, 0);
  perto(k.valorInsumos, somaInsumos(estado), "valor em insumos real");
  assert.equal(k.numeroVendas, 1);
  assert.equal(k.vendasPorTipo.receptiva, 1);
  assert.equal(k.vendasPorCanal["Boca a boca"], 1);
  perto(k.recebidoPorForma.pix, 210);
  perto(k.recebidoPorForma.dinheiro, 0, "dinheiro cancelado fora");
});

test("entrada manual no acabado sem produção", async () => {
  const { registrarEntradaManualAcabado } = await import("../js/fluxo.js");
  const r = registrarEntradaManualAcabado(estadoVazio(), {
    id: "ACAB-MANUAL", produto: "Produto Pronto", tipo: "perfume",
    frasco: "50ml", quantidade: 7, custoUnitario: 16, precoVenda: 50,
    data: "2026-01-10",
  });
  assert.equal(r.estoqueAcabado.quantidade, 7);
  perto(r.estoqueAcabado.valorCustoTotal, 112);
  assert.equal(r.estado.insumos.length, 0);
  assert.equal(r.estado.lotesAmbar.length, 0);
  assert.ok(r.estado.movimentacoes.some((m) => m.tipo === "entrada_manual_estoque_acabado"));
});

test("venda cadastra cliente novo sem duplicar existente", () => {
  const { estado: e1, estoqueAcabado } = ateEstoqueAcabado();
  const base = {
    data: "2026-01-22", estoqueAcabadoId: estoqueAcabado.id,
    quantidade: 1, precoUnitario: 70, canal: "WhatsApp",
    tipoVenda: "ativa", formaPagamento: "pix",
  };
  const r1 = registrarVendaOperacional(e1, { ...base,
    cliente: "Maria Nova", criarCliente: true, clienteContato: "85999990000" });
  assert.equal(r1.estado.clientes.length, 1);
  assert.equal(r1.cliente.nome, "Maria Nova");
  assert.equal(r1.venda.clienteId, r1.cliente.id);
  assert.ok(r1.documentos.some((d) => d.colecao === "stockflow_clientes"));
  const r2 = registrarVendaOperacional(r1.estado, { ...base,
    cliente: "maria nova", criarCliente: true });
  assert.equal(r2.estado.clientes.length, 1);
  assert.equal(r2.venda.cliente, "Maria Nova");
});
