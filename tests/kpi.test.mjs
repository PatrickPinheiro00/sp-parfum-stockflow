import test from "node:test";
import assert from "node:assert/strict";
import { computeKPIs } from "../js/kpi.js";

const perto = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.005, `${msg || ""} ${a} != ${b}`);
const estoque = [
  { produto: "Asad", frasco: "50ml", quantidade: 10, custoUnitario: 16, valorCustoTotal: 160 },
  { produto: "Yara", frasco: "25ml", quantidade: 5, custoUnitario: 10, valorCustoTotal: 50 },
];

test("lucro automático: custo real + estimado do histórico + giro", () => {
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
  // custos: 16 real + 16 estimado (Asad 50ml) + 10 média 25ml + 10 Yara = 52
  perto(k.custoItensVendidos, 52);
  perto(k.lucroBruto, 220 - 52);
  perto(k.lucroLiquido, 220 - 52 - 20);
  perto(k.margemLiquida, (220 - 72) / 220);
  assert.equal(k.vendasCustoEstimado, 3);
  assert.equal(k.vendasSemCusto, 0);
  // giro 2º semestre: (16+16+10) / 210
  perto(k.giroSemestre, 42 / 210);
});

test("giro aguardando sem estoque; lucro null sem custo nem base", () => {
  const k = computeKPIs({
    vendas: [{ data: "2026-08-10", essenciaProduto: "X", tamanho: "50ml", precoVenda: 70 }],
    estoqueAcabado: [],
  }, 2026, new Date(2026, 11, 7));
  assert.equal(k.giroSemestre, null);
  assert.equal(k.lucroBruto, null);
  assert.equal(k.vendasSemCusto, 1);
});
