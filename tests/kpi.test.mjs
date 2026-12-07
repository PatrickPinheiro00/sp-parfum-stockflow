import test from "node:test";
import assert from "node:assert/strict";
import { computeKPIs } from "../js/kpi.js";

const perto = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.005, `${msg || ""} ${a} != ${b}`);
const estoque = [
  { produto: "Asad", frasco: "50ml", quantidade: 10, custoUnitario: 16, valorCustoTotal: 160 },
  { produto: "Yara", frasco: "25ml", quantidade: 5, custoUnitario: 10, valorCustoTotal: 50 },
];
// Proporção de custo do Base44 em 2026: (18134,26 − 12304,03) / 18134,26
const PROP_2026 = 5830.23 / 18134.26;

test("lucro automático: custo real + custo do Base44 no histórico + giro", () => {
  const k = computeKPIs({
    vendas: [
      { data: "2026-08-10", essenciaProduto: "Asad", tamanho: "50ml", precoVenda: 70, entradaCaixa: 70, custoItens: 16 },
      { data: "2026-09-10", essenciaProduto: "asad", tamanho: "50 ml", precoVenda: 70, entradaCaixa: 70 },
      { data: "2026-10-10", essenciaProduto: "Desconhecido", tamanho: "25ml", precoVenda: 40, entradaCaixa: 40 },
      { data: "2026-02-10", essenciaProduto: "Yara", tamanho: "25ml", precoVenda: 40, entradaCaixa: 40 },
    ],
    estoqueAcabado: estoque,
    financeiro: [{ data: "2026-08-01", tipo: "despesa", valor: 20, status: "pago" }],
  }, 2026, new Date(2026, 11, 7));
  // custos: 16 real + (70+40+40) × proporção Base44 2026
  const custo = 16 + 150 * PROP_2026;
  perto(k.custoItensVendidos, custo);
  perto(k.lucroBruto, 220 - custo);
  perto(k.lucroLiquido, 220 - custo - 20);
  perto(k.margemLiquida, (220 - custo - 20) / 220);
  assert.equal(k.vendasCustoEstimado, 3);
  assert.equal(k.vendasCustoBase44, 3);
  assert.equal(k.vendasSemCusto, 0);
  // giro 2º semestre: (16 + 110 × proporção) / 210
  perto(k.giroSemestre, (16 + 110 * PROP_2026) / 210);
});

test("proporção do Base44 muda por ano (2025 e 2024)", () => {
  const k2025 = computeKPIs({
    vendas: [{ data: "2025-08-10", precoVenda: 100, entradaCaixa: 100 }],
    estoqueAcabado: estoque,
  }, 2025, new Date(2026, 11, 7));
  perto(k2025.custoItensVendidos, 100 * (4499.20 / 13408.79));
  const k2024 = computeKPIs({
    vendas: [{ data: "2024-11-15", precoVenda: 50, entradaCaixa: 50 }],
    estoqueAcabado: estoque,
  }, 2024, new Date(2026, 11, 7));
  perto(k2024.custoItensVendidos, 24);
  perto(k2024.lucroBruto, 26);
});

test("giro aguardando sem estoque; lucro usa custo do Base44", () => {
  const k = computeKPIs({
    vendas: [{ data: "2026-08-10", essenciaProduto: "X", tamanho: "50ml", precoVenda: 70 }],
    estoqueAcabado: [],
  }, 2026, new Date(2026, 11, 7));
  assert.equal(k.giroSemestre, null);
  perto(k.lucroBruto, 70 * (12304.03 / 18134.26));
  assert.equal(k.vendasSemCusto, 0);
});
