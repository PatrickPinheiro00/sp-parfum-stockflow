// Lógica pura do fluxo operacional compra → produção → âmbar →
// envasamento → estoque acabado → venda (e cancelamento com estorno).
//
// Sem Firebase, sem DOM e sem dados embutidos: cada função recebe o
// estado atual, valida TUDO antes de aplicar, e devolve um novo estado
// mais a lista de documentos a gravar ({colecao, id, dados}), para o
// app persistir em lote e para os testes conferirem a conservação de
// quantidades e custos.
//
// Decisões de Patrick (07/12/2026) embutidas aqui:
// - compra com recebimento somente total, abastecendo insumos;
// - frete rateado por quantidade dentro do custo do insumo;
// - desconto NÃO reduz custo: vira lançamento financeiro rastreável;
// - dinheiro/Pix pagos no ato; cartão gera conta a pagar com vencimento;
// - quantidades de produção e de envase informadas a cada vez;
// - custo real por lote; maceração padrão perfume 15 dias, demais 0,
//   editável por lote; envasar antes da liberação avisa e pede
//   confirmação (não trava), registrando a confirmação;
// - venda baixa direto na confirmação, sem etapa de entrega; canal e
//   tipo separados; Pix/dinheiro/prazo com vencimento definido na venda;
// - cancelamento estorna estoque e financeiro sem apagar histórico.

export const COLECOES = {
  clientes: "stockflow_clientes",
  compras: "stockflow_compras",
  vendas: "stockflow_vendas",
  estoqueAcabado: "stockflow_estoque_acabado",
  insumos: "stockflow_insumos",
  lotesAmbar: "stockflow_lotes_ambar",
  movimentacoes: "stockflow_movimentacoes",
  financeiro: "stockflow_financeiro",
  auditoria: "stockflow_auditoria",
};

export const CANAIS_VENDA = ["WhatsApp", "Instagram", "Facebook", "Presencial", "Boca a boca"];
export const TIPOS_VENDA = ["ativa", "receptiva", "recompra"];
export const TIPOS_PRODUTO = ["perfume", "hidratante", "body splash", "aromatizador"];
export const MACERACAO_PADRAO = { perfume: 15, hidratante: 0, "body splash": 0, aromatizador: 0 };

const EPS = 1e-9;
export const arredondarDinheiro = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const arredondarQtd = (v) => Math.round(Number(v) * 1e6) / 1e6;

export function normalizarTexto(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim().replace(/\s+/g, " ");
}
function slug(s) {
  return normalizarTexto(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "sem-nome";
}
function numero(v, campo) {
  // pt-BR: 1.000 = 1000, 1,5 = 1.5, 1.234,56 = 1234.56.
  // Vazio/nulo/texto inválido não vira 0 silencioso.
  let n = NaN;
  if (typeof v === "number") n = v;
  else if (typeof v === "string") {
    const texto = v.trim().replace(/^R\$\s*/i, "");
    if (/^-?(\d{1,3}(\.\d{3})+(,\d+)?|\d+(,\d+)?|\d+\.\d+)$/.test(texto)) {
      n = texto.includes(",")
        ? Number(texto.replace(/\./g, "").replace(",", "."))
        : /^-?\d{1,3}(\.\d{3})+$/.test(texto)
          ? Number(texto.replace(/\./g, ""))
          : Number(texto);
    }
  }
  if (!Number.isFinite(n)) throw new Error(`Valor inválido em ${campo}.`);
  return n;
}
function positivo(v, campo) {
  const n = numero(v, campo);
  if (n <= 0) throw new Error(`${campo} deve ser maior que zero.`);
  return n;
}
function naoNegativo(v, campo) {
  const n = v === undefined || v === null || v === "" ? 0 : numero(v, campo);
  if (n < 0) throw new Error(`${campo} não pode ser negativo.`);
  return n;
}
function dataValida(iso, campo = "data") {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""))) {
    throw new Error(`${campo} deve estar no formato AAAA-MM-DD.`);
  }
  const d = new Date(iso + "T12:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) {
    throw new Error(`${campo} inválida.`);
  }
  return iso;
}
export function somarDias(iso, dias) {
  const d = new Date(dataValida(iso) + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + Number(dias || 0));
  return d.toISOString().slice(0, 10);
}
function textoObrigatorio(v, campo) {
  const s = String(v || "").trim();
  if (!s) throw new Error(`${campo} é obrigatório.`);
  return s;
}

export function estadoVazio() {
  return {
    clientes: [], insumos: [], lotesAmbar: [], estoqueAcabado: [], compras: [],
    vendas: [], financeiro: [], movimentacoes: [], auditoria: [],
    envasamentos: [],
  };
}
function clonarEstado(estado = {}) {
  const base = estadoVazio();
  for (const k of Object.keys(base)) base[k] = structuredClone(estado[k] || []);
  return base;
}
function gerarId(estado, prefixo, colecaoEstado) {
  // Sufixo aleatório: coleções não carregadas por inteiro (auditoria)
  // não podem gerar o mesmo id a cada operação.
  const existentes = new Set((estado[colecaoEstado] || []).map((r) => r.id));
  let id;
  do {
    id = `${prefixo}-${Date.now().toString(36).toUpperCase()}-` +
      Math.random().toString(36).slice(2, 6).toUpperCase();
  } while (existentes.has(id));
  return id;
}

// Coletor de documentos a persistir (upsert por coleção+id).
function coletor() {
  const mapa = new Map();
  return {
    gravar(colecao, registro) {
      const { id, ...dados } = registro;
      mapa.set(colecao + "/" + id, { colecao, id, dados: structuredClone(dados) });
    },
    lista() { return [...mapa.values()]; },
  };
}
function movimentar(estado, docs, mov) {
  const registro = { id: gerarId(estado, "MOV", "movimentacoes"), ...mov };
  estado.movimentacoes.push(registro);
  docs.gravar(COLECOES.movimentacoes, registro);
  return registro;
}
function auditar(estado, docs, registro) {
  const item = { id: gerarId(estado, "AUD", "auditoria"), ...registro };
  estado.auditoria.push(item);
  docs.gravar(COLECOES.auditoria, item);
  return item;
}
function lancarFinanceiro(estado, docs, lancamento) {
  const registro = { id: gerarId(estado, "FIN", "financeiro"), ...lancamento };
  estado.financeiro.push(registro);
  docs.gravar(COLECOES.financeiro, registro);
  return registro;
}

/* ---------------- Parsers dos textareas ---------------- */

// Uma linha por item: nome;etapa(producao/envase);unidade;quantidade;valorTotal
export function parseItensCompra(texto) {
  const linhas = String(texto || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!linhas.length) throw new Error("Informe ao menos um item da compra.");
  return linhas.map((linha, i) => {
    const partes = linha.split(";").map((p) => p.trim());
    if (partes.length !== 5) {
      throw new Error(`Item ${i + 1}: use nome;etapa;unidade;quantidade;valorTotal.`);
    }
    const [nome, etapaBruta, unidade, quantidade, valorTotal] = partes;
    const etapa = normalizarTexto(etapaBruta);
    if (etapa !== "producao" && etapa !== "envase") {
      throw new Error(`Item ${i + 1}: etapa deve ser producao ou envase.`);
    }
    return {
      nome: textoObrigatorio(nome, `nome do item ${i + 1}`),
      etapa,
      unidade: textoObrigatorio(unidade, `unidade do item ${i + 1}`),
      quantidade: positivo(quantidade, `quantidade do item ${i + 1}`),
      valorTotal: naoNegativo(valorTotal, `valor total do item ${i + 1}`),
    };
  });
}

// Uma linha por insumo: nome;quantidade
export function parseQuantidadesInsumos(texto) {
  const linhas = String(texto || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!linhas.length) throw new Error("Informe ao menos um insumo com quantidade.");
  return linhas.map((linha, i) => {
    const partes = linha.split(";").map((p) => p.trim());
    if (partes.length !== 2) throw new Error(`Insumo ${i + 1}: use nome;quantidade.`);
    return {
      nome: textoObrigatorio(partes[0], `nome do insumo ${i + 1}`),
      quantidade: positivo(partes[1], `quantidade do insumo ${i + 1}`),
    };
  });
}
function itensComoArray(itens, parser) {
  if (typeof itens === "string") return parser(itens);
  if (Array.isArray(itens) && itens.length) return itens;
  throw new Error("Informe os itens.");
}

/* ---------------- Insumos: saldo e baixa ---------------- */

function acharInsumo(estado, nome, etapa) {
  const alvo = normalizarTexto(nome);
  return estado.insumos.find((i) =>
    normalizarTexto(i.nome) === alvo && (!etapa || i.etapa === etapa));
}
// Confere saldo de todos antes de baixar qualquer um (sem baixa parcial).
function conferirEBaixarInsumos(estado, docs, pedidos, etapa, contexto) {
  const preparados = pedidos.map((p) => {
    const insumo = acharInsumo(estado, p.nome, etapa);
    if (!insumo) throw new Error(`Insumo de ${etapa} não encontrado: ${p.nome}.`);
    const quantidade = positivo(p.quantidade, `quantidade de ${p.nome}`);
    if (quantidade > (insumo.quantidade || 0) + EPS) {
      const erro = new Error(
        `Saldo insuficiente de ${insumo.nome}: precisa ${quantidade} ${insumo.unidade}, ` +
        `tem ${insumo.quantidade || 0} ${insumo.unidade}.`);
      erro.codigo = "SALDO_INSUFICIENTE";
      throw erro;
    }
    return { insumo, quantidade, custo: arredondarDinheiro(quantidade * (insumo.custoUnitario || 0)) };
  });
  // Mesmo insumo repetido: a soma também precisa caber no saldo.
  const somas = new Map();
  for (const p of preparados) somas.set(p.insumo.id, (somas.get(p.insumo.id) || 0) + p.quantidade);
  for (const p of preparados) {
    if (somas.get(p.insumo.id) > (p.insumo.quantidade || 0) + EPS) {
      const erro = new Error(`Saldo insuficiente de ${p.insumo.nome} para a soma informada.`);
      erro.codigo = "SALDO_INSUFICIENTE";
      throw erro;
    }
  }
  let custoTotal = 0;
  for (const p of preparados) {
    const antes = p.insumo.quantidade || 0;
    p.insumo.quantidade = arredondarQtd(antes - p.quantidade);
    p.insumo.valorEstoque = arredondarDinheiro(
      Math.max(0, (p.insumo.valorEstoque || 0) - p.custo));
    if (p.insumo.quantidade <= EPS) { p.insumo.quantidade = 0; p.insumo.valorEstoque = 0; }
    else p.insumo.custoUnitario = p.insumo.valorEstoque / p.insumo.quantidade;
    custoTotal = arredondarDinheiro(custoTotal + p.custo);
    docs.gravar(COLECOES.insumos, p.insumo);
    movimentar(estado, docs, {
      tipo: contexto.tipoMovimentacao, data: contexto.data,
      insumoId: p.insumo.id, insumo: p.insumo.nome, etapa,
      quantidade: -p.quantidade, unidade: p.insumo.unidade,
      saldoAntes: antes, saldoDepois: p.insumo.quantidade,
      custo: p.custo, origemTipo: contexto.origemTipo, origemId: contexto.origemId,
      usuario: contexto.usuario || "",
    });
  }
  return { custoTotal, detalhes: preparados.map((p) => ({
    insumoId: p.insumo.id, nome: p.insumo.nome, quantidade: p.quantidade,
    unidade: p.insumo.unidade, custo: p.custo,
  })) };
}

/* ---------------- 1) Compra operacional ---------------- */

export function registrarCompraOperacional(estadoAtual, entrada = {}) {
  const estado = clonarEstado(estadoAtual);
  const docs = coletor();
  const fornecedor = textoObrigatorio(entrada.fornecedor, "fornecedor");
  const data = dataValida(entrada.data);
  const pagamento = normalizarTexto(entrada.pagamento || entrada.formaPagamento);
  if (!["dinheiro", "pix", "cartao"].includes(pagamento)) {
    throw new Error("Pagamento da compra deve ser dinheiro, pix ou cartão.");
  }
  const vencimento = pagamento === "cartao"
    ? dataValida(entrada.vencimento, "vencimento do cartão") : (entrada.vencimento || "");
  const frete = arredondarDinheiro(naoNegativo(entrada.frete, "frete"));
  const desconto = arredondarDinheiro(naoNegativo(entrada.desconto, "desconto"));
  const itens = itensComoArray(entrada.itens, parseItensCompra).map((item) => ({
    nome: textoObrigatorio(item.nome, "nome do item"),
    etapa: normalizarTexto(item.etapa),
    unidade: textoObrigatorio(item.unidade, "unidade do item"),
    quantidade: positivo(item.quantidade, "quantidade do item"),
    valorTotal: arredondarDinheiro(naoNegativo(item.valorTotal, "valor total do item")),
  }));
  for (const item of itens) {
    if (item.etapa !== "producao" && item.etapa !== "envase") {
      throw new Error(`Etapa inválida para ${item.nome}: use producao ou envase.`);
    }
  }
  const totalItens = arredondarDinheiro(itens.reduce((s, i) => s + i.valorTotal, 0));
  const quantidadeTotal = itens.reduce((s, i) => s + i.quantidade, 0);
  const totalAPagar = arredondarDinheiro(totalItens + frete - desconto);
  if (totalAPagar < 0) throw new Error("Desconto maior que itens + frete.");
  // Frete dividido pela quantidade de produtos/itens, somado ao custo.
  const fretePorUnidade = quantidadeTotal > 0 ? frete / quantidadeTotal : 0;

  const compra = {
    id: entrada.id || gerarId(estado, "COMP-OP", "compras"),
    data, fornecedor, fornecedorRegistrado: fornecedor,
    pagamento, pagamentoRegistrado: pagamento, vencimento,
    frete, desconto, totalItens, totalAPagar, totalRegistrado: totalAPagar,
    quantidadeItens: itens.length, status: "recebida", recebimento: "total",
    abasteceuEstoqueInsumos: true, somenteHistorico: false, operacional: true,
    origem: "StockFlow operacional", usuario: entrada.usuario || "",
    itens: [],
  };

  for (const item of itens) {
    const freteItem = arredondarDinheiro(fretePorUnidade * item.quantidade);
    // Desconto NÃO entra aqui: custo = valor do item + frete rateado.
    const custoTotalItem = arredondarDinheiro(item.valorTotal + freteItem);
    let insumo = estado.insumos.find((i) =>
      normalizarTexto(i.nome) === normalizarTexto(item.nome) &&
      i.etapa === item.etapa && normalizarTexto(i.unidade) === normalizarTexto(item.unidade));
    if (!insumo) {
      insumo = {
        id: "INS-" + slug(item.etapa) + "-" + slug(item.nome) + "-" + slug(item.unidade),
        nome: item.nome, etapa: item.etapa, unidade: item.unidade,
        quantidade: 0, custoUnitario: 0, valorEstoque: 0,
      };
      // Colisão de id com outro insumo: desambigua.
      if (estado.insumos.some((i) => i.id === insumo.id)) {
        insumo.id = gerarId(estado, "INS", "insumos");
      }
      estado.insumos.push(insumo);
    }
    const antes = insumo.quantidade || 0;
    insumo.quantidade = arredondarQtd(antes + item.quantidade);
    insumo.valorEstoque = arredondarDinheiro((insumo.valorEstoque || 0) + custoTotalItem);
    insumo.custoUnitario = insumo.quantidade > 0
      ? insumo.valorEstoque / insumo.quantidade : 0;
    docs.gravar(COLECOES.insumos, insumo);
    compra.itens.push({
      ...item, insumoId: insumo.id, freteRateado: freteItem,
      custoTotal: custoTotalItem,
      custoUnitario: item.quantidade > 0 ? custoTotalItem / item.quantidade : 0,
    });
    movimentar(estado, docs, {
      tipo: "entrada_insumo_compra", data, insumoId: insumo.id,
      insumo: insumo.nome, etapa: item.etapa, quantidade: item.quantidade,
      unidade: item.unidade, saldoAntes: antes, saldoDepois: insumo.quantidade,
      custo: custoTotalItem, origemTipo: "compra", origemId: compra.id,
      fornecedor, usuario: entrada.usuario || "",
    });
  }

  estado.compras.push(compra);
  docs.gravar(COLECOES.compras, compra);

  if (pagamento === "cartao") {
    lancarFinanceiro(estado, docs, {
      tipo: "conta_pagar", data, vencimento, valor: totalAPagar,
      status: "aberta", formaPagamento: "cartao", fornecedor,
      compraId: compra.id, descricao: `Compra ${compra.id} — ${fornecedor}`,
      usuario: entrada.usuario || "",
    });
  } else {
    lancarFinanceiro(estado, docs, {
      tipo: "pagamento_compra", data, vencimento: data, valor: totalAPagar,
      status: "pago", formaPagamento: pagamento, fornecedor,
      compraId: compra.id, descricao: `Compra ${compra.id} — ${fornecedor}`,
      usuario: entrada.usuario || "",
    });
  }
  if (desconto > 0) {
    lancarFinanceiro(estado, docs, {
      tipo: "desconto_obtido", data, valor: desconto, status: "registrado",
      formaPagamento: pagamento, fornecedor, compraId: compra.id,
      percentual: totalItens + frete > 0
        ? Math.round((desconto / (totalItens + frete)) * 10000) / 100 : 0,
      descricao: `Desconto da compra ${compra.id} — ${fornecedor}`,
      usuario: entrada.usuario || "",
    });
  }
  auditar(estado, docs, {
    acao: "compra_operacional", data, compraId: compra.id, fornecedor,
    pagamento, totalAPagar, frete, desconto, usuario: entrada.usuario || "",
  });
  return { estado, compra, documentos: docs.lista() };
}

/* ---------------- 2) Produção → lote âmbar ---------------- */

export function registrarProducao(estadoAtual, entrada = {}) {
  const estado = clonarEstado(estadoAtual);
  const docs = coletor();
  const produto = textoObrigatorio(entrada.produto, "produto");
  const tipo = normalizarTexto(entrada.tipo || "perfume");
  if (!TIPOS_PRODUTO.includes(tipo)) {
    throw new Error("Tipo deve ser perfume, hidratante, body splash ou aromatizador.");
  }
  const data = dataValida(entrada.data);
  const volume = positivo(entrada.volume, "volume do lote");
  const diasMaceracao = entrada.diasMaceracao === undefined ||
      entrada.diasMaceracao === null || entrada.diasMaceracao === ""
    ? MACERACAO_PADRAO[tipo]
    : Math.max(0, Math.round(numero(entrada.diasMaceracao, "dias de maceração")));
  const pedidos = itensComoArray(entrada.insumos, parseQuantidadesInsumos);

  const lote = {
    id: entrada.id || gerarId(estado, "AMB", "lotesAmbar"),
    produto, tipo, dataProducao: data,
    volumeTotal: volume, volumeDisponivel: volume, unidadeVolume: entrada.unidadeVolume || "L",
    custoTotal: 0, custoPorVolume: 0,
    diasMaceracao, dataLiberacao: somarDias(data, diasMaceracao),
    status: diasMaceracao > 0 ? "macerando" : "liberado",
    insumosConsumidos: [], confirmacoesAntesLiberacao: [],
    usuario: entrada.usuario || "",
  };
  const baixa = conferirEBaixarInsumos(estado, docs, pedidos, "producao", {
    tipoMovimentacao: "saida_insumo_producao", data,
    origemTipo: "producao", origemId: lote.id, usuario: entrada.usuario,
  });
  lote.custoTotal = baixa.custoTotal;
  lote.custoPorVolume = volume > 0 ? baixa.custoTotal / volume : 0;
  lote.insumosConsumidos = baixa.detalhes;
  estado.lotesAmbar.push(lote);
  docs.gravar(COLECOES.lotesAmbar, lote);
  movimentar(estado, docs, {
    tipo: "entrada_lote_ambar", data, loteAmbarId: lote.id, produto, tipoProduto: tipo,
    quantidade: volume, unidade: lote.unidadeVolume, custo: lote.custoTotal,
    dataLiberacao: lote.dataLiberacao, origemTipo: "producao", origemId: lote.id,
    usuario: entrada.usuario || "",
  });
  auditar(estado, docs, {
    acao: "producao", data, loteAmbarId: lote.id, produto, tipo,
    volume, custoTotal: lote.custoTotal, diasMaceracao,
    dataLiberacao: lote.dataLiberacao, usuario: entrada.usuario || "",
  });
  return { estado, lote, documentos: docs.lista() };
}

/* ---------------- 3) Envasamento → estoque acabado ---------------- */

export function registrarEnvasamento(estadoAtual, entrada = {}) {
  const estado = clonarEstado(estadoAtual);
  const docs = coletor();
  const data = dataValida(entrada.data);
  const lote = estado.lotesAmbar.find((l) => l.id === entrada.loteAmbarId);
  if (!lote) throw new Error("Lote âmbar não encontrado.");
  const volumeUsado = positivo(entrada.volumeUsado, "volume usado do âmbar");
  if (volumeUsado > (lote.volumeDisponivel || 0) + EPS) {
    const erro = new Error(
      `Volume insuficiente no lote ${lote.id}: precisa ${volumeUsado}, ` +
      `tem ${lote.volumeDisponivel || 0}.`);
    erro.codigo = "SALDO_INSUFICIENTE";
    throw erro;
  }
  const unidades = positivo(entrada.unidades, "unidades envasadas");
  if (!Number.isInteger(unidades)) throw new Error("Unidades envasadas devem ser inteiras.");
  const frasco = textoObrigatorio(entrada.frasco, "frasco");
  const precoVenda = arredondarDinheiro(naoNegativo(entrada.precoVenda, "preço de venda"));
  const pedidos = itensComoArray(entrada.insumos, parseQuantidadesInsumos);

  const antesLiberacao = data < lote.dataLiberacao;
  if (antesLiberacao && !entrada.confirmouAntesLiberacao) {
    const erro = new Error(
      `Lote ${lote.id} em maceração até ${lote.dataLiberacao}. ` +
      "Confirme para envasar antes da liberação.");
    erro.codigo = "ANTES_DA_LIBERACAO";
    erro.dataLiberacao = lote.dataLiberacao;
    throw erro;
  }

  const envasamentoId = entrada.id || gerarId(estado, "ENV", "envasamentos");
  const baixa = conferirEBaixarInsumos(estado, docs, pedidos, "envase", {
    tipoMovimentacao: "saida_insumo_envase", data,
    origemTipo: "envasamento", origemId: envasamentoId, usuario: entrada.usuario,
  });
  const custoAmbar = arredondarDinheiro(volumeUsado * (lote.custoPorVolume || 0));
  const volumeAntes = lote.volumeDisponivel || 0;
  lote.volumeDisponivel = arredondarQtd(volumeAntes - volumeUsado);
  lote.custoTotal = arredondarDinheiro(Math.max(0, (lote.custoTotal || 0) - custoAmbar));
  if (lote.volumeDisponivel <= EPS) {
    lote.volumeDisponivel = 0; lote.custoTotal = 0; lote.status = "esgotado";
  } else if (data >= lote.dataLiberacao) lote.status = "liberado";
  if (antesLiberacao) {
    lote.confirmacoesAntesLiberacao = [
      ...(lote.confirmacoesAntesLiberacao || []),
      { data, envasamentoId, usuario: entrada.usuario || "" },
    ];
  }
  docs.gravar(COLECOES.lotesAmbar, lote);
  movimentar(estado, docs, {
    tipo: "saida_lote_ambar_envase", data, loteAmbarId: lote.id,
    produto: lote.produto, quantidade: -volumeUsado, unidade: lote.unidadeVolume || "L",
    saldoAntes: volumeAntes, saldoDepois: lote.volumeDisponivel, custo: custoAmbar,
    antesDaLiberacao: antesLiberacao,
    confirmouAntesLiberacao: antesLiberacao ? true : false,
    origemTipo: "envasamento", origemId: envasamentoId, usuario: entrada.usuario || "",
  });

  const custoTotal = arredondarDinheiro(custoAmbar + baixa.custoTotal);
  const custoUnitario = custoTotal / unidades;
  const acabado = {
    id: entrada.estoqueAcabadoId || gerarId(estado, "ACAB", "estoqueAcabado"),
    tipo: lote.tipo, produto: lote.produto, frasco,
    quantidade: unidades, custoUnitario, precoVenda,
    margemPercentual: custoUnitario > 0
      ? Math.round(((precoVenda - custoUnitario) / custoUnitario) * 10000) / 100 : null,
    status: "disponivel", valorCustoTotal: custoTotal,
    valorVendaTotal: arredondarDinheiro(precoVenda * unidades),
    loteAmbarId: lote.id, envasamentoId, dataEnvasamento: data,
    origem: "StockFlow operacional", usuario: entrada.usuario || "",
  };
  estado.estoqueAcabado.push(acabado);
  docs.gravar(COLECOES.estoqueAcabado, acabado);
  const envasamento = {
    id: envasamentoId, data, loteAmbarId: lote.id, volumeUsado, unidades,
    frasco, precoVenda, custoAmbar, custoEnvase: baixa.custoTotal,
    custoTotal, custoUnitario, estoqueAcabadoId: acabado.id,
    antesDaLiberacao: antesLiberacao,
    confirmouAntesLiberacao: antesLiberacao ? true : false,
    insumosConsumidos: baixa.detalhes, usuario: entrada.usuario || "",
  };
  estado.envasamentos.push(envasamento);
  movimentar(estado, docs, {
    tipo: "entrada_estoque_acabado", data, estoqueAcabadoId: acabado.id,
    produto: acabado.produto, frasco, quantidade: unidades, unidade: "un",
    custo: custoTotal, custoUnitario, loteAmbarId: lote.id,
    origemTipo: "envasamento", origemId: envasamentoId, usuario: entrada.usuario || "",
  });
  auditar(estado, docs, {
    acao: "envasamento", data, envasamentoId, loteAmbarId: lote.id,
    unidades, custoUnitario, antesDaLiberacao: antesLiberacao,
    confirmouAntesLiberacao: antesLiberacao ? true : false,
    usuario: entrada.usuario || "",
  });
  return { estado, envasamento, estoqueAcabado: acabado, documentos: docs.lista() };
}

/* ---------------- Entrada manual no estoque acabado ----------------
   Produto que não passou pela produção (igual ao Base44): entra direto
   no acabado com custo/preço informados, sem baixar insumo nem âmbar. */
export function registrarEntradaManualAcabado(estadoAtual, entrada = {}) {
  const estado = clonarEstado(estadoAtual);
  const docs = coletor();
  const data = dataValida(entrada.data);
  const produto = textoObrigatorio(entrada.produto, "produto");
  const tipo = textoObrigatorio(entrada.tipo, "tipo").toLowerCase();
  if (!TIPOS_PRODUTO.includes(tipo)) throw new Error("Tipo de produto inválido.");
  const frasco = textoObrigatorio(entrada.frasco, "frasco");
  const quantidade = positivo(entrada.quantidade, "quantidade");
  if (!Number.isInteger(quantidade)) throw new Error("Quantidade deve ser inteira.");
  const custoUnitario = arredondarDinheiro(naoNegativo(entrada.custoUnitario, "custo unitário"));
  const precoVenda = arredondarDinheiro(naoNegativo(entrada.precoVenda, "preço de venda"));
  const id = entrada.id || gerarId(estado, "ACAB", "estoqueAcabado");
  const acabado = {
    id, tipo, produto, frasco, quantidade, custoUnitario, precoVenda,
    margemPercentual: custoUnitario > 0
      ? Math.round(((precoVenda - custoUnitario) / custoUnitario) * 10000) / 100 : null,
    status: "disponivel",
    valorCustoTotal: arredondarDinheiro(custoUnitario * quantidade),
    valorVendaTotal: arredondarDinheiro(precoVenda * quantidade),
    loteAmbarId: "", envasamentoId: "", entradaManual: true, dataEntrada: data,
    observacoes: String(entrada.observacoes || "").trim(),
    origem: "Lançamento manual (sem produção)", usuario: entrada.usuario || "",
  };
  estado.estoqueAcabado.push(acabado);
  docs.gravar(COLECOES.estoqueAcabado, acabado);
  movimentar(estado, docs, {
    tipo: "entrada_manual_estoque_acabado", data, estoqueAcabadoId: id,
    produto, frasco, quantidade, unidade: "un",
    custo: acabado.valorCustoTotal, custoUnitario,
    origemTipo: "lancamento_manual", origemId: id, usuario: entrada.usuario || "",
  });
  auditar(estado, docs, {
    acao: "entrada_manual_estoque_acabado", data, estoqueAcabadoId: id,
    produto, tipo, frasco, quantidade, custoUnitario, precoVenda,
    usuario: entrada.usuario || "",
  });
  return { estado, estoqueAcabado: acabado, documentos: docs.lista() };
}

/* ---------------- 4) Venda operacional ---------------- */

export function registrarVendaOperacional(estadoAtual, entrada = {}) {
  const estado = clonarEstado(estadoAtual);
  const docs = coletor();
  const data = dataValida(entrada.data);
  let cliente = textoObrigatorio(entrada.cliente, "cliente");
  // Cliente novo pode nascer na própria venda, sem sair da tela.
  let clienteRegistro = estado.clientes.find((c) =>
    normalizarTexto(c.nome) === normalizarTexto(cliente));
  if (clienteRegistro) cliente = clienteRegistro.nome;
  else if (entrada.criarCliente) {
    clienteRegistro = {
      id: entrada.clienteId || gerarId(estado, "CLI", "clientes"),
      nome: cliente, contato: String(entrada.clienteContato || "").trim(),
      quantidadeVendas: 0, totalComprado: 0, totalRecebido: 0,
      saldoAberto: 0, vendasPendentes: 0,
      primeiraCompra: data, ultimaCompra: data,
      origem: "Cadastro na venda", usuario: entrada.usuario || "",
    };
    estado.clientes.push(clienteRegistro);
    docs.gravar(COLECOES.clientes, clienteRegistro);
  }
  const item = estado.estoqueAcabado.find((i) => i.id === entrada.estoqueAcabadoId);
  if (!item) throw new Error("Item de estoque acabado não encontrado.");
  const quantidade = positivo(entrada.quantidade, "quantidade da venda");
  if (!Number.isInteger(quantidade)) throw new Error("Quantidade da venda deve ser inteira.");
  const saldoItem = naoNegativo(item.quantidade, "quantidade em estoque");
  if (quantidade > saldoItem) {
    const erro = new Error(
      `Saldo insuficiente de ${item.produto} ${item.frasco}: ` +
      `precisa ${quantidade}, tem ${saldoItem}.`);
    erro.codigo = "SALDO_INSUFICIENTE";
    throw erro;
  }
  const canal = CANAIS_VENDA.find((c) => normalizarTexto(c) === normalizarTexto(entrada.canal));
  if (!canal) throw new Error("Canal deve ser WhatsApp, Instagram, Facebook, Presencial ou Boca a boca.");
  const tipoVenda = normalizarTexto(entrada.tipoVenda || entrada.tipo);
  if (!TIPOS_VENDA.includes(tipoVenda)) {
    throw new Error("Tipo de venda deve ser ativa, receptiva ou recompra.");
  }
  const formaPagamento = normalizarTexto(entrada.formaPagamento);
  if (!["pix", "dinheiro", "prazo"].includes(formaPagamento)) {
    throw new Error("Forma de pagamento deve ser Pix, dinheiro ou prazo.");
  }
  const vencimento = formaPagamento === "prazo"
    ? dataValida(entrada.vencimento, "vencimento do prazo") : "";
  const precoUnitario = entrada.precoUnitario !== undefined
    ? arredondarDinheiro(numero(entrada.precoUnitario, "preço unitário"))
    : arredondarDinheiro(numero(item.precoVenda ?? 0, "preço de venda do item"));
  if (precoUnitario < 0) throw new Error("preço unitário não pode ser negativo.");
  const total = arredondarDinheiro(precoUnitario * quantidade);
  const custoUnitario = naoNegativo(item.custoUnitario, "custo unitário do item");
  const custoItens = arredondarDinheiro(custoUnitario * quantidade);
  const lucroBruto = arredondarDinheiro(total - custoItens);

  const saldoAntes = saldoItem;
  item.quantidade = saldoAntes - quantidade;
  item.valorCustoTotal = arredondarDinheiro(Math.max(0, (item.valorCustoTotal || 0) - custoItens));
  item.valorVendaTotal = arredondarDinheiro(precoUnitario * item.quantidade);
  item.status = item.quantidade > 0 ? "disponivel" : "esgotado";
  docs.gravar(COLECOES.estoqueAcabado, item);

  const venda = {
    id: entrada.id || gerarId(estado, "VEN-OP", "vendas"),
    data, cliente, clienteId: clienteRegistro ? clienteRegistro.id : (entrada.clienteId || ""),
    estoqueAcabadoId: item.id, loteAmbarId: item.loteAmbarId || "",
    tipoProduto: item.tipo, essenciaProduto: item.produto, tamanho: item.frasco,
    quantidade, precoUnitario, precoVenda: total,
    custoUnitario, custoItens, lucroBruto,
    canalVenda: canal, tipoVenda, formaPagamento, vencimento,
    entradaCaixa: formaPagamento === "prazo" ? 0 : total,
    saldo: formaPagamento === "prazo" ? total : 0,
    statusPagamento: formaPagamento === "prazo" ? "Pendente" : "Pago",
    situacaoVenda: "Confirmada", status: "confirmada",
    operacional: true, origem: "StockFlow operacional",
    usuario: entrada.usuario || "",
  };
  estado.vendas.push(venda);
  docs.gravar(COLECOES.vendas, venda);
  movimentar(estado, docs, {
    tipo: "saida_estoque_acabado_venda", data, estoqueAcabadoId: item.id,
    produto: item.produto, frasco: item.frasco, quantidade: -quantidade,
    unidade: "un", saldoAntes, saldoDepois: item.quantidade, custo: custoItens,
    origemTipo: "venda", origemId: venda.id, usuario: entrada.usuario || "",
  });

  let lancamento;
  if (formaPagamento === "prazo") {
    lancamento = lancarFinanceiro(estado, docs, {
      tipo: "conta_receber", data, vencimento, valor: total, status: "aberta",
      formaPagamento, cliente, vendaId: venda.id,
      cobrancaPreparada: true,
      textoCobranca: `Olá, ${cliente}! Sua compra na SP Parfum de ` +
        `${total.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} ` +
        `vence em ${vencimento.slice(8, 10)}/${vencimento.slice(5, 7)}/${vencimento.slice(0, 4)}. ` +
        "Qualquer dúvida, me chama por aqui.",
      descricao: `Venda ${venda.id} — ${cliente}`, usuario: entrada.usuario || "",
    });
  } else {
    lancamento = lancarFinanceiro(estado, docs, {
      tipo: "recebimento_venda", data, vencimento: data, valor: total,
      status: "recebido", formaPagamento, cliente, vendaId: venda.id,
      descricao: `Venda ${venda.id} — ${cliente}`, usuario: entrada.usuario || "",
    });
  }
  auditar(estado, docs, {
    acao: "venda_operacional", data, vendaId: venda.id, cliente,
    total, custoItens, lucroBruto, canal, tipoVenda, formaPagamento,
    usuario: entrada.usuario || "",
  });
  return { estado, venda, lancamento, cliente: clienteRegistro || null,
    documentos: docs.lista() };
}

/* ---------------- 5) Cancelamento com estorno ---------------- */

export function cancelarVendaOperacional(estadoAtual, entrada = {}) {
  const estado = clonarEstado(estadoAtual);
  const docs = coletor();
  const data = dataValida(entrada.data || new Date().toISOString().slice(0, 10));
  const venda = estado.vendas.find((v) => v.id === entrada.vendaId);
  if (!venda) throw new Error("Venda não encontrada.");
  if (!venda.operacional) throw new Error("Só vendas operacionais podem ser canceladas por aqui.");
  if (venda.status === "cancelada") throw new Error("Venda já cancelada.");

  const item = estado.estoqueAcabado.find((i) => i.id === venda.estoqueAcabadoId);
  if (!item) throw new Error("Item de estoque da venda não encontrado para estorno.");
  const saldoAntes = item.quantidade || 0;
  item.quantidade = saldoAntes + (venda.quantidade || 0);
  item.valorCustoTotal = arredondarDinheiro((item.valorCustoTotal || 0) + (venda.custoItens || 0));
  item.valorVendaTotal = arredondarDinheiro((item.precoVenda || 0) * item.quantidade);
  item.status = "disponivel";
  docs.gravar(COLECOES.estoqueAcabado, item);
  movimentar(estado, docs, {
    tipo: "entrada_estoque_acabado_estorno", data, estoqueAcabadoId: item.id,
    produto: item.produto, frasco: item.frasco, quantidade: venda.quantidade || 0,
    unidade: "un", saldoAntes, saldoDepois: item.quantidade,
    custo: venda.custoItens || 0, origemTipo: "cancelamento_venda",
    origemId: venda.id, usuario: entrada.usuario || "",
  });

  // Financeiro: marca os lançamentos da venda e cria o estorno,
  // sem apagar nada do histórico.
  const originais = estado.financeiro.filter((f) => f.vendaId === venda.id &&
    ["recebimento_venda", "conta_receber"].includes(f.tipo) &&
    !["estornado", "cancelado"].includes(f.status));
  for (const f of originais) {
    f.status = f.tipo === "conta_receber" ? "cancelado" : "estornado";
    f.estornadoEm = data;
    docs.gravar(COLECOES.financeiro, f);
    lancarFinanceiro(estado, docs, {
      tipo: f.tipo === "conta_receber" ? "estorno_conta_receber" : "estorno_recebimento",
      data, valor: arredondarDinheiro(-(f.valor || 0)), status: "estornado",
      formaPagamento: f.formaPagamento, cliente: venda.cliente,
      vendaId: venda.id, lancamentoOriginalId: f.id,
      descricao: `Estorno da venda ${venda.id} — ${venda.cliente}`,
      usuario: entrada.usuario || "",
    });
  }

  venda.valoresOriginais = {
    precoVenda: venda.precoVenda, entradaCaixa: venda.entradaCaixa,
    saldo: venda.saldo, custoItens: venda.custoItens, lucroBruto: venda.lucroBruto,
  };
  venda.status = "cancelada";
  venda.situacaoVenda = "Cancelada";
  venda.statusPagamento = "Cancelado";
  venda.entradaCaixa = 0;
  venda.saldo = 0;
  venda.canceladaEm = data;
  venda.motivoCancelamento = entrada.motivo || "";
  docs.gravar(COLECOES.vendas, venda);
  auditar(estado, docs, {
    acao: "cancelamento_venda", data, vendaId: venda.id,
    motivo: entrada.motivo || "", usuario: entrada.usuario || "",
  });
  return { estado, venda, documentos: docs.lista() };
}
