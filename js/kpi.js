// Cálculos puros do Dashboard a partir dos registros importados.
// KPIs sem fonte de dados nesta versão retornam null (a tela mostra
// "aguardando dados", nunca zero falso).

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const yearOf = (iso) => (iso && /^\d{4}/.test(iso) ? Number(iso.slice(0, 4)) : null);
const monthOf = (iso) => (iso && /^\d{4}-\d{2}/.test(iso) ? Number(iso.slice(5, 7)) : null);

export function availableYears(vendas, compras) {
  const years = new Set();
  for (const v of vendas) { const y = yearOf(v.data); if (y) years.add(y); }
  for (const c of compras) { const y = yearOf(c.data); if (y) years.add(y); }
  return [...years].sort((a, b) => b - a);
}

const cancelada = (v) => v.status === "cancelada" ||
  String(v.situacaoVenda || "").toLowerCase() === "cancelada";

const norm = (v) => String(v || "").toLowerCase().normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const normFrasco = (v) => norm(v).replace(/\s/g, "");

export function computeKPIs({ vendas = [], compras = [], clientes = [],
  insumos = [], financeiro = [], revendedores = [], estoqueAcabado = [] },
  year, hoje = new Date()) {
  // Canceladas ficam no histórico, mas fora de todos os KPIs.
  const vAno = vendas.filter((v) => yearOf(v.data) === year && !cancelada(v));
  const cAno = compras.filter((c) => yearOf(c.data) === year);

  const faturamento = vAno.reduce((s, v) => s + num(v.precoVenda), 0);
  const recebido = vAno.reduce((s, v) => s + num(v.entradaCaixa), 0);
  const meses = Array.from({ length: 12 }, (_, i) => ({
    mes: i + 1, faturamento: 0, vendas: 0,
  }));
  for (const v of vAno) {
    const m = monthOf(v.data);
    if (m) { meses[m - 1].faturamento += num(v.precoVenda); meses[m - 1].vendas++; }
  }

  // A receber: saldo aberto das vendas (clientes). Revendedores ainda
  // não têm dados nesta versão.
  const abertas = vendas.filter((v) => num(v.saldo) > 0.005 && !cancelada(v));
  const aReceberClientes = abertas.reduce((s, v) => s + num(v.saldo), 0);

  const rankingMap = new Map();
  for (const v of vAno) {
    const nome = (v.essenciaProduto || "").trim();
    if (!nome) continue;
    const r = rankingMap.get(nome) || { nome, quantidade: 0, valor: 0 };
    r.quantidade += num(v.quantidade) || 1; r.valor += num(v.precoVenda);
    rankingMap.set(nome, r);
  }
  const ranking = [...rankingMap.values()]
    .sort((a, b) => b.quantidade - a.quantidade || b.valor - a.valor)
    .slice(0, 10);

  const clientesNovos = clientes.filter((c) => yearOf(c.primeiraCompra) === year).length;
  const comRecompra = clientes.filter((c) => num(c.quantidadeVendas) > 1).length;
  const taxaRecompra = clientes.length ? comRecompra / clientes.length : null;

  const recebidoPorForma = { pix: 0, dinheiro: 0, prazo: 0, naoInformado: 0 };
  const vendasPorTipo = { ativa: 0, receptiva: 0, recompra: 0 };
  const vendasPorCanal = {};
  for (const v of vAno) {
    const forma = (v.formaPagamento || "").toLowerCase();
    if (forma in recebidoPorForma) recebidoPorForma[forma] += num(v.entradaCaixa);
    else recebidoPorForma.naoInformado += num(v.entradaCaixa);
    const tipo = (v.tipoVenda || "ativa").toLowerCase();
    vendasPorTipo[tipo in vendasPorTipo ? tipo : "ativa"]++;
    const canal = v.canalVenda && v.canalVenda !== "Venda Ativa" ? v.canalVenda : "Presencial";
    vendasPorCanal[canal] = (vendasPorCanal[canal] || 0) + 1;
  }

  // Lucro automático sobre todas as vendas do ano: custo real quando
  // a venda tem custoItens; histórico sem custo é estimado pelo custo
  // unitário atual do estoque acabado (produto+frasco, depois produto,
  // depois média do frasco). Sem nenhuma base, a venda fica fora e é
  // contada em vendasSemCusto — nada além disso é inventado.
  const custoPorProdutoFrasco = new Map(), custoPorProduto = new Map(),
    somaFrasco = new Map();
  for (const i of estoqueAcabado) {
    if (typeof i.custoUnitario !== "number" || i.custoUnitario <= 0) continue;
    const prod = norm(i.produto), frasco = normFrasco(i.frasco);
    if (prod && !custoPorProdutoFrasco.has(prod + "|" + frasco))
      custoPorProdutoFrasco.set(prod + "|" + frasco, i.custoUnitario);
    if (prod && !custoPorProduto.has(prod)) custoPorProduto.set(prod, i.custoUnitario);
    if (frasco) {
      const a = somaFrasco.get(frasco) || { soma: 0, n: 0 };
      a.soma += i.custoUnitario; a.n++; somaFrasco.set(frasco, a);
    }
  }
  const custoDaVenda = (v) => {
    if (typeof v.custoItens === "number") return { custo: v.custoItens, estimado: false };
    const prod = norm(v.essenciaProduto), frasco = normFrasco(v.tamanho || v.frasco);
    const qtd = num(v.quantidade) || 1;
    const unit = custoPorProdutoFrasco.get(prod + "|" + frasco) ??
      custoPorProduto.get(prod) ??
      (somaFrasco.has(frasco) ? somaFrasco.get(frasco).soma / somaFrasco.get(frasco).n : null);
    return unit === null ? null : { custo: unit * qtd, estimado: true };
  };
  let faturamentoComCusto = 0, custoItensVendidos = 0,
    vendasComCusto = 0, vendasCustoEstimado = 0, vendasSemCusto = 0;
  for (const v of vAno) {
    const c = custoDaVenda(v);
    if (!c) { vendasSemCusto++; continue; }
    faturamentoComCusto += num(v.precoVenda);
    custoItensVendidos += c.custo; vendasComCusto++;
    if (c.estimado) vendasCustoEstimado++;
  }
  const lucroBruto = vendasComCusto ? faturamentoComCusto - custoItensVendidos : null;
  // Giro do semestre atual: custo dos itens vendidos no semestre
  // dividido pelo valor atual do estoque acabado a custo.
  const estoqueAcabadoValor = estoqueAcabado.reduce((s, i) => s +
    (typeof i.valorCustoTotal === "number" ? i.valorCustoTotal
      : num(i.quantidade) * num(i.custoUnitario)), 0);
  const estoqueAcabadoUnidades = estoqueAcabado.reduce(
    (s, i) => s + num(i.quantidade), 0);
  const mesAtual = hoje.getMonth() + 1;
  const semestreMeses = mesAtual <= 6 ? [1, 2, 3, 4, 5, 6] : [7, 8, 9, 10, 11, 12];
  const custoSemestre = vAno
    .filter((v) => semestreMeses.includes(monthOf(v.data)))
    .reduce((s, v) => s + (custoDaVenda(v)?.custo || 0), 0);
  const giroSemestre = estoqueAcabadoValor > 0
    ? custoSemestre / estoqueAcabadoValor : null;
  const finAno = financeiro.filter((f) => yearOf(f.data) === year &&
    !["estornado", "cancelado"].includes(f.status));
  const despesasAno = finAno.filter((f) => f.tipo === "despesa")
    .reduce((s, f) => s + num(f.valor), 0);
  const perdasAno = finAno.filter((f) => f.tipo === "perda")
    .reduce((s, f) => s + num(f.valor), 0);
  const lucroLiquido = lucroBruto === null ? null : lucroBruto - despesasAno - perdasAno;
  const valorInsumos = insumos.reduce((s, i) =>
    s + (typeof i.valorEstoque === "number" ? i.valorEstoque
      : num(i.quantidade) * num(i.custoUnitario)), 0);

  return {
    ano: year,
    faturamento,
    recebido,
    meses,
    numeroVendas: vAno.length,
    ticketMedio: vAno.length ? faturamento / vAno.length : null,
    aReceberClientes,
    vendasAbertas: abertas.length,
    aReceberRevendedores: revendedores.reduce(
      (s, r) => s + Math.max(num(r.saldoDevedor), 0), 0),
    ranking,
    clientesNovos,
    taxaRecompra,
    totalClientes: clientes.length,
    descontosCompras: cAno.reduce((s, c) => s + num(c.desconto), 0),
    fretesCompras: cAno.reduce((s, c) => s + num(c.frete), 0),
    totalCompras: cAno.reduce((s, c) =>
      s + num(c.totalRegistrado ?? c.totalAPagar), 0),
    numeroCompras: cAno.length,
    lucroBruto, lucroLiquido,
    margemLiquida: lucroLiquido !== null && faturamentoComCusto > 0
      ? lucroLiquido / faturamentoComCusto : null,
    vendasComCusto, vendasCustoEstimado, vendasSemCusto,
    faturamentoComCusto, custoItensVendidos, custoSemestre,
    estoqueAcabadoUnidades, estoqueAcabadoValor,
    valorInsumos, giroSemestre,
    abaixoMinimo: estoqueAcabado.filter((i) => num(i.quantidade) < 5).length,
    despesasAno, perdasAno, vendasPorTipo, vendasPorCanal, recebidoPorForma,
  };
}
