import test from "node:test";
import assert from "node:assert/strict";
import { toNumber } from "../js/csv.js";
import { computeKPIs } from "../js/kpi.js";
import { estadoVazio, registrarVendaOperacional } from "../js/fluxo.js";

test("parser pt-BR: milhar, decimal e inválidos", () => {
  assert.equal(toNumber("1.000"), 1000);
  assert.equal(toNumber("1,5"), 1.5);
  assert.equal(toNumber("1.234,56"), 1234.56);
  assert.equal(toNumber("1.234.567"), 1234567);
  assert.equal(toNumber("R$ 70,00"), 70);
  assert.equal(toNumber("1e3"), null);
  assert.equal(toNumber("(10)"), null);
  assert.equal(toNumber("abc123"), null);
  assert.equal(toNumber(""), null);
  assert.equal(toNumber(NaN), null);
});

test("KPI não quebra com mês inválido, NaN e registro ruim", () => {
  const k = computeKPIs({
    vendas: [
      { data: "2026-13-10", precoVenda: 70, entradaCaixa: 70, custoItens: NaN },
      { data: "2026-02-10", precoVenda: NaN, essenciaProduto: 42, formaPagamento: 7 },
      null, "lixo",
    ],
    estoqueAcabado: [{ quantidade: 3, valorCustoTotal: NaN, custoUnitario: 10 }],
    insumos: [{ quantidade: 2, valorEstoque: Infinity, custoUnitario: 5 }],
  }, 2026);
  assert.equal(k.numeroVendas, 2);
  assert.ok(Number.isFinite(k.faturamento));
  assert.ok(Number.isFinite(k.lucroBruto));
  assert.equal(k.estoqueAcabadoValor, 30);
  assert.equal(k.valorInsumos, 10);
  assert.equal(k.meses.reduce((s, m) => s + m.vendas, 0), 1);
});

const estadoVenda = (item) => {
  const e = estadoVazio();
  e.estoqueAcabado.push({ id: "EST-1", tipo: "perfume", produto: "Asad",
    frasco: "50ml", quantidade: 10, precoVenda: 70, custoUnitario: 16,
    valorCustoTotal: 160, ...item });
  return e;
};
const vendaBase = { data: "2026-01-22", cliente: "Cliente", estoqueAcabadoId: "EST-1",
  quantidade: 1, canal: "WhatsApp", tipoVenda: "ativa", formaPagamento: "pix" };

test("venda rejeita preço/quantidade inválidos e aceita pt-BR", () => {
  assert.throws(() => registrarVendaOperacional(estadoVenda(),
    { ...vendaBase, precoUnitario: -5 }), /negativo/);
  assert.throws(() => registrarVendaOperacional(estadoVenda(),
    { ...vendaBase, precoUnitario: null }), /inválido/);
  assert.throws(() => registrarVendaOperacional(estadoVenda(),
    { ...vendaBase, precoUnitario: NaN }), /inválido/);
  assert.throws(() => registrarVendaOperacional(estadoVenda(),
    { ...vendaBase, quantidade: "abc" }), /inválido/);
  assert.throws(() => registrarVendaOperacional(estadoVenda({ precoVenda: -70 }),
    vendaBase), /negativo/);
  const { venda } = registrarVendaOperacional(estadoVenda(),
    { ...vendaBase, precoUnitario: "1.000,50" });
  assert.equal(venda.precoVenda, 1000.5);
});
