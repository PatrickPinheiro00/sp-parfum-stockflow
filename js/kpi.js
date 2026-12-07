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

export function computeKPIs({ vendas = [], compras = [], clientes = [] }, year) {
  const vAno = vendas.filter((v) => yearOf(v.data) === year);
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
  const abertas = vendas.filter((v) => num(v.saldo) > 0.005);
  const aReceberClientes = abertas.reduce((s, v) => s + num(v.saldo), 0);

  const rankingMap = new Map();
  for (const v of vAno) {
    const nome = (v.essenciaProduto || "").trim();
    if (!nome) continue;
    const r = rankingMap.get(nome) || { nome, quantidade: 0, valor: 0 };
    r.quantidade++; r.valor += num(v.precoVenda);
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
    const canal = v.canalVenda && v.canalVenda !== "Venda Ativa" ? v.canalVenda : "Sem canal informado";
    vendasPorCanal[canal] = (vendasPorCanal[canal] || 0) + 1;
  }

  return {
    ano: year,
    faturamento,
    recebido,
    meses,
    numeroVendas: vAno.length,
    ticketMedio: vAno.length ? faturamento / vAno.length : null,
    aReceberClientes,
    vendasAbertas: abertas.length,
    aReceberRevendedores: null, // sem dados nesta versão
    ranking,
    clientesNovos,
    taxaRecompra,
    totalClientes: clientes.length,
    descontosCompras: cAno.reduce((s, c) => s + num(c.desconto), 0),
    fretesCompras: cAno.reduce((s, c) => s + num(c.frete), 0),
    totalCompras: cAno.reduce((s, c) => s + num(c.totalRegistrado), 0),
    numeroCompras: cAno.length,
    // KPIs fechados que dependem de módulos ainda não alimentados:
    lucroBruto: null, lucroLiquido: null, margemLiquida: null,
    estoqueAcabadoUnidades: null, estoqueAcabadoValor: null,
    valorInsumos: 0, giroSemestre: null, abaixoMinimo: null,
    despesasAno: 0, perdasAno: 0, vendasPorTipo, vendasPorCanal, recebidoPorForma,
  };
}
