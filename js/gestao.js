// Gestão: revendedores, despesas/perdas, CRM e exportação.
// Lógica pura (sem Firebase/DOM), no mesmo padrão de fluxo.js:
// recebe estado, valida tudo, devolve novo estado + documentos.

import { arredondarDinheiro, normalizarTexto, somarDias } from "./fluxo.js";

export const COLECOES_GESTAO = {
  revendedores: "stockflow_revendedores",
  transferencias: "stockflow_transferencias_revendedor",
  crm: "stockflow_crm",
  vendas: "stockflow_vendas",
  estoqueAcabado: "stockflow_estoque_acabado",
  movimentacoes: "stockflow_movimentacoes",
  financeiro: "stockflow_financeiro",
  auditoria: "stockflow_auditoria",
};
export const MODALIDADES_REVENDEDOR = ["consignado", "cartao", "prazo"];
export const CATEGORIAS_DESPESA = [
  "anúncios", "entrega/frete", "taxas", "embalagem", "transporte",
  "internet/telefone", "impostos", "outras",
];
export const CATEGORIAS_PERDA = [
  "avaria", "quebra", "vencimento", "extravio", "amostra", "outras",
];
export const TIPOS_CONTATO_CRM = ["pos-venda", "recompra", "cobranca", "outro"];

function texto(v, campo) {
  const s = String(v || "").trim();
  if (!s) throw new Error(`${campo} é obrigatório.`);
  return s;
}
function numeroPositivo(v, campo) {
  const n = Number(String(v ?? "").replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${campo} deve ser maior que zero.`);
  return n;
}
function numeroNaoNegativo(v, campo) {
  if (v === undefined || v === null || v === "") return 0;
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n < 0) throw new Error(`${campo} não pode ser negativo.`);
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
function estadoBase(estado = {}) {
  const base = {
    revendedores: [], transferencias: [], crm: [], vendas: [],
    estoqueAcabado: [], financeiro: [], movimentacoes: [], auditoria: [],
  };
  for (const k of Object.keys(base)) base[k] = structuredClone(estado[k] || []);
  return base;
}
function gerarId(estado, prefixo, colecao) {
  const existentes = new Set((estado[colecao] || []).map((r) => r.id));
  let id;
  do {
    id = `${prefixo}-${Date.now().toString(36).toUpperCase()}-` +
      Math.random().toString(36).slice(2, 6).toUpperCase();
  } while (existentes.has(id));
  return id;
}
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
  const r = { id: gerarId(estado, "MOV", "movimentacoes"), ...mov };
  estado.movimentacoes.push(r); docs.gravar(COLECOES_GESTAO.movimentacoes, r);
}
function auditar(estado, docs, reg) {
  const r = { id: gerarId(estado, "AUD", "auditoria"), ...reg };
  estado.auditoria.push(r); docs.gravar(COLECOES_GESTAO.auditoria, r);
}
function lancar(estado, docs, lanc) {
  const r = { id: gerarId(estado, "FIN", "financeiro"), ...lanc };
  estado.financeiro.push(r); docs.gravar(COLECOES_GESTAO.financeiro, r);
  return r;
}
// Lotes do revendedor: cada transferência é um lote próprio (data, custo,
// preço e modalidade não se misturam). Estoque antigo agregado
// (estoqueEmPoder) é migrado para lotes sem perda.
export function lotesRevendedor(rev) {
  if (!Array.isArray(rev.lotes)) {
    rev.lotes = (rev.estoqueEmPoder || []).filter((i) => i.quantidade > 0)
      .map((i, idx) => ({
        id: i.loteId || `LOTE-MIG-${rev.id || "REV"}-${idx + 1}`,
        transferenciaId: i.transferenciaId || "",
        dataEntrada: i.dataEntrada || rev.dataCadastro || "",
        estoqueAcabadoId: i.estoqueAcabadoId, produto: i.produto,
        tipo: i.tipo || "", frasco: i.frasco || "",
        quantidadeInicial: i.quantidadeInicial || i.quantidade,
        quantidade: i.quantidade, custoUnitario: i.custoUnitario || 0,
        precoTransferencia: i.precoTransferencia || 0,
        modalidade: i.modalidade || "consignado",
      }));
  }
  if (!Array.isArray(rev.amostras)) rev.amostras = [];
  return rev.lotes;
}
function recalcularRevendedor(rev) {
  const lotes = lotesRevendedor(rev).filter((l) => l.quantidade > 0);
  rev.lotes = lotes;
  // estoqueEmPoder derivado (compatibilidade com telas/KPIs existentes).
  const porItem = new Map();
  for (const l of lotes) {
    const atual = porItem.get(l.estoqueAcabadoId) || {
      estoqueAcabadoId: l.estoqueAcabadoId, produto: l.produto, tipo: l.tipo,
      frasco: l.frasco, quantidade: 0, custoUnitario: l.custoUnitario || 0,
      precoTransferencia: l.precoTransferencia || 0, modalidade: l.modalidade,
    };
    atual.quantidade += l.quantidade;
    atual.precoTransferencia = l.precoTransferencia || 0;
    atual.modalidade = l.modalidade;
    porItem.set(l.estoqueAcabadoId, atual);
  }
  rev.estoqueEmPoder = [...porItem.values()];
  rev.unidadesEmPoder = lotes.reduce((s, l) => s + l.quantidade, 0);
  rev.valorEmPoder = arredondarDinheiro(
    lotes.reduce((s, l) => s + l.quantidade * (l.precoTransferencia || 0), 0));
  rev.lucroPotencialEmPoder = arredondarDinheiro(lotes
    .filter((l) => (l.modalidade || "consignado") === "consignado")
    .reduce((s, l) => s + l.quantidade *
      ((l.precoTransferencia || 0) - (l.custoUnitario || 0)), 0));
  rev.saldoDevedor = arredondarDinheiro(rev.saldoDevedor || 0);
}
// Resumo financeiro do revendedor. Lucro realizado vem das vendas dele:
// cartão/prazo já nasce venda na transferência; consignado nasce no acerto.
// Assim não há dupla contagem.
export function resumoRevendedor(rev, vendas = []) {
  const lotes = lotesRevendedor(rev).filter((l) => l.quantidade > 0);
  const minhas = vendas.filter((v) => v.revendedorId === rev.id &&
    v.status !== "cancelada" &&
    String(v.situacaoVenda || "").toLowerCase() !== "cancelada");
  const porProduto = new Map();
  for (const v of minhas) {
    const produto = v.essenciaProduto || v.produto || "";
    const atual = porProduto.get(produto) ||
      { produto, quantidade: 0, total: 0, lucroRealizado: 0 };
    atual.quantidade += v.quantidade || 0;
    atual.total = arredondarDinheiro(atual.total + (v.precoVenda || 0));
    atual.lucroRealizado = arredondarDinheiro(
      atual.lucroRealizado + (v.lucroBruto || 0));
    porProduto.set(produto, atual);
  }
  return {
    unidadesEmPoder: lotes.reduce((s, l) => s + l.quantidade, 0),
    valorEmPoder: arredondarDinheiro(lotes.reduce(
      (s, l) => s + l.quantidade * (l.precoTransferencia || 0), 0)),
    lucroPotencialEmPoder: arredondarDinheiro(lotes
      .filter((l) => (l.modalidade || "consignado") === "consignado")
      .reduce((s, l) => s + l.quantidade *
        ((l.precoTransferencia || 0) - (l.custoUnitario || 0)), 0)),
    lucroRealizado: arredondarDinheiro(
      minhas.reduce((s, v) => s + (v.lucroBruto || 0), 0)),
    saldoDevedor: arredondarDinheiro(rev.saldoDevedor || 0),
    lucroPorProduto: [...porProduto.values()]
      .sort((a, b) => b.lucroRealizado - a.lucroRealizado),
  };
}
// Importação de revendedores (Base44): monta os documentos já com lotes
// em poder a partir das transferências marcadas emPoder. Não baixa o
// estoque acabado nem cria venda/financeiro (saldo já vem no cadastro).
export function montarImportacaoRevendedores(revendedores = [], transferencias = []) {
  const porRev = new Map();
  for (const t of transferencias) {
    if (!t.emPoder) continue;
    if (!porRev.has(t.revendedorId)) porRev.set(t.revendedorId, []);
    porRev.get(t.revendedorId).push({
      id: "LOTE-" + t.id, transferenciaId: t.id,
      dataEntrada: t.data, estoqueAcabadoId: t.estoqueAcabadoId,
      produto: t.produto, tipo: t.tipoProduto || "Perfume",
      frasco: t.frasco, quantidadeInicial: t.quantidade,
      quantidade: t.quantidade, custoUnitario: t.custoUnitario || 0,
      precoTransferencia: t.precoUnitario || 0,
      modalidade: t.modalidade || "prazo", vencimento: t.vencimento || "",
    });
  }
  return revendedores.map((r) => {
    const rev = { ...r, lotes: porRev.get(r.id) || [], amostras: r.amostras || [] };
    recalcularRevendedor(rev);
    return rev;
  });
}
// Baixa FIFO: lote mais antigo primeiro. Por lote específico se loteId vier.
function alocarBaixa(rev, entrada, quantidade, { soConsignado = false } = {}) {
  let lotes = lotesRevendedor(rev).filter((l) => l.quantidade > 0);
  if (entrada.loteId) lotes = lotes.filter((l) => l.id === entrada.loteId);
  else if (entrada.estoqueAcabadoId) {
    lotes = lotes.filter((l) => l.estoqueAcabadoId === entrada.estoqueAcabadoId);
  }
  if (soConsignado) {
    lotes = lotes.filter((l) => (l.modalidade || "consignado") === "consignado");
  }
  lotes = [...lotes].sort((a, b) =>
    String(a.dataEntrada || "").localeCompare(String(b.dataEntrada || "")));
  const disponivel = lotes.reduce((s, l) => s + l.quantidade, 0);
  if (!lotes.length || disponivel <= 0) {
    throw new Error(soConsignado
      ? "Revendedor não tem esse produto consignado em poder."
      : "Revendedor não tem esse produto em poder.");
  }
  if (quantidade > disponivel) {
    throw new Error("Quantidade maior que o estoque em poder do revendedor.");
  }
  const modalidades = new Set(lotes.slice(0, lotes.findIndex((l, i) =>
    lotes.slice(0, i + 1).reduce((s, x) => s + x.quantidade, 0) >= quantidade) + 1)
    .map((l) => l.modalidade || "consignado"));
  if (modalidades.size > 1) {
    throw new Error("Produto com modalidades diferentes: baixe por lote.");
  }
  const alocacoes = [];
  let restante = quantidade;
  for (const lote of lotes) {
    if (restante <= 0) break;
    const q = Math.min(restante, lote.quantidade);
    alocacoes.push({ lote, quantidade: q });
    restante -= q;
  }
  return alocacoes;
}
function acharRevendedor(estado, id) {
  const rev = estado.revendedores.find((r) => r.id === id);
  if (!rev) throw new Error("Revendedor não encontrado.");
  if (rev.ativo === false) throw new Error("Revendedor inativo.");
  lotesRevendedor(rev);
  return rev;
}

/* ---------------- Revendedores ---------------- */

export function cadastrarRevendedor(estadoAtual, entrada = {}) {
  const estado = estadoBase(estadoAtual);
  const docs = coletor();
  const nome = texto(entrada.nome, "nome do revendedor");
  if (estado.revendedores.some((r) =>
      normalizarTexto(r.nome) === normalizarTexto(nome) && r.ativo !== false)) {
    throw new Error("Já existe revendedor ativo com esse nome.");
  }
  const revendedor = {
    id: entrada.id || gerarId(estado, "REV", "revendedores"),
    nome, contato: String(entrada.contato || "").trim(),
    limiteCredito: arredondarDinheiro(numeroNaoNegativo(entrada.limiteCredito, "limite de crédito")),
    ativo: true, saldoDevedor: 0, estoqueEmPoder: [], lotes: [], amostras: [],
    unidadesEmPoder: 0, valorEmPoder: 0,
    dataCadastro: dataValida(entrada.data || new Date().toISOString().slice(0, 10)),
    usuario: entrada.usuario || "",
  };
  estado.revendedores.push(revendedor);
  docs.gravar(COLECOES_GESTAO.revendedores, revendedor);
  auditar(estado, docs, { acao: "cadastro_revendedor", revendedorId: revendedor.id,
    nome, usuario: entrada.usuario || "" });
  return { estado, revendedor, documentos: docs.lista() };
}

// Transferência: baixa o acabado e coloca em poder do revendedor.
// Consignado: débito só no acerto. Cartão/prazo: venda + conta a receber.
export function transferirParaRevendedor(estadoAtual, entrada = {}) {
  const estado = estadoBase(estadoAtual);
  const docs = coletor();
  const data = dataValida(entrada.data);
  const rev = acharRevendedor(estado, entrada.revendedorId);
  const item = estado.estoqueAcabado.find((i) => i.id === entrada.estoqueAcabadoId);
  if (!item) throw new Error("Item de estoque acabado não encontrado.");
  const quantidade = numeroPositivo(entrada.quantidade, "quantidade");
  if (!Number.isInteger(quantidade)) throw new Error("Quantidade deve ser inteira.");
  if (quantidade > (item.quantidade || 0)) {
    const e = new Error(`Saldo insuficiente de ${item.produto}: tem ${item.quantidade || 0}.`);
    e.codigo = "SALDO_INSUFICIENTE"; throw e;
  }
  const modalidade = normalizarTexto(entrada.modalidade);
  if (!MODALIDADES_REVENDEDOR.includes(modalidade)) {
    throw new Error("Modalidade deve ser consignado, cartão ou prazo.");
  }
  const vencimento = modalidade === "consignado" ? ""
    : dataValida(entrada.vencimento, "vencimento");
  const precoUnitario = entrada.precoUnitario !== undefined && entrada.precoUnitario !== ""
    ? arredondarDinheiro(numeroNaoNegativo(entrada.precoUnitario, "preço unitário"))
    : arredondarDinheiro(item.precoVenda || 0);
  const total = arredondarDinheiro(precoUnitario * quantidade);
  if (modalidade !== "consignado" && rev.limiteCredito > 0 &&
      (rev.saldoDevedor || 0) + total > rev.limiteCredito + 0.005) {
    throw new Error("Transferência acima do limite de crédito do revendedor.");
  }

  const saldoAntes = item.quantidade || 0;
  const custoItens = arredondarDinheiro((item.custoUnitario || 0) * quantidade);
  item.quantidade = saldoAntes - quantidade;
  item.valorCustoTotal = arredondarDinheiro(Math.max(0, (item.valorCustoTotal || 0) - custoItens));
  item.valorVendaTotal = arredondarDinheiro((item.precoVenda || 0) * item.quantidade);
  item.status = item.quantidade > 0 ? "disponivel" : "esgotado";
  docs.gravar(COLECOES_GESTAO.estoqueAcabado, item);

  const transferenciaId = entrada.id || gerarId(estado, "TRF-REV", "transferencias");
  const lote = {
    id: entrada.loteId || gerarId(estado, "LOTE-REV", "transferencias"),
    transferenciaId, dataEntrada: data,
    estoqueAcabadoId: item.id, produto: item.produto, tipo: item.tipo,
    frasco: item.frasco, quantidadeInicial: quantidade, quantidade,
    custoUnitario: item.custoUnitario || 0,
    precoTransferencia: precoUnitario, modalidade,
  };
  rev.lotes.push(lote);

  const transferencia = {
    id: transferenciaId, loteId: lote.id,
    data, revendedorId: rev.id, revendedor: rev.nome,
    estoqueAcabadoId: item.id, produto: item.produto, tipoProduto: item.tipo,
    frasco: item.frasco, quantidade, precoUnitario, total, custoItens,
    modalidade, vencimento, status: "em_poder_do_revendedor",
    motivo: String(entrada.motivo || "").trim(),
    usuario: entrada.usuario || "",
  };
  estado.transferencias.push(transferencia);
  docs.gravar(COLECOES_GESTAO.transferencias, transferencia);
  movimentar(estado, docs, {
    tipo: "transferencia_revendedor", data, estoqueAcabadoId: item.id,
    produto: item.produto, frasco: item.frasco, quantidade: -quantidade,
    unidade: "un", saldoAntes, saldoDepois: item.quantidade, custo: custoItens,
    revendedorId: rev.id, revendedor: rev.nome, modalidade,
    origemTipo: "transferencia_revendedor", origemId: transferencia.id,
    usuario: entrada.usuario || "",
  });

  let venda = null;
  if (modalidade !== "consignado") {
    rev.saldoDevedor = arredondarDinheiro((rev.saldoDevedor || 0) + total);
    venda = {
      id: entrada.vendaId || gerarId(estado, "VEN-REV", "vendas"),
      data, cliente: rev.nome, clienteId: "", revendedorId: rev.id,
      estoqueAcabadoId: item.id, tipoProduto: item.tipo,
      essenciaProduto: item.produto, tamanho: item.frasco, quantidade,
      precoUnitario, precoVenda: total, custoUnitario: item.custoUnitario || 0,
      custoItens, lucroBruto: arredondarDinheiro(total - custoItens),
      canalVenda: "Presencial", tipoVenda: "ativa",
      formaPagamento: modalidade, vencimento, entradaCaixa: 0, saldo: total,
      statusPagamento: "Pendente", situacaoVenda: "Confirmada",
      status: "confirmada", operacional: true, revendedor: true,
      transferenciaId: transferencia.id, origem: "Revendedor " + modalidade,
      usuario: entrada.usuario || "",
    };
    estado.vendas.push(venda);
    docs.gravar(COLECOES_GESTAO.vendas, venda);
    lancar(estado, docs, {
      tipo: "conta_receber_revendedor", data, vencimento, valor: total,
      status: "aberta", formaPagamento: modalidade, cliente: rev.nome,
      revendedorId: rev.id, vendaId: venda.id, transferenciaId: transferencia.id,
      descricao: `Revendedor ${rev.nome} — ${item.produto}`,
      usuario: entrada.usuario || "",
    });
  }
  recalcularRevendedor(rev);
  docs.gravar(COLECOES_GESTAO.revendedores, rev);
  auditar(estado, docs, { acao: "transferencia_revendedor", data,
    transferenciaId: transferencia.id, revendedorId: rev.id, modalidade,
    quantidade, total, usuario: entrada.usuario || "" });
  return { estado, transferencia, venda, lote, revendedor: rev, documentos: docs.lista() };
}

// Devolução (consignado): volta ao estoque acabado, sem venda/débito.
// Baixa FIFO do lote mais antigo, ou do lote informado.
export function devolverDeRevendedor(estadoAtual, entrada = {}) {
  const estado = estadoBase(estadoAtual);
  const docs = coletor();
  const data = dataValida(entrada.data);
  const rev = acharRevendedor(estado, entrada.revendedorId);
  const quantidade = numeroPositivo(entrada.quantidade, "quantidade");
  if (!Number.isInteger(quantidade)) throw new Error("Quantidade deve ser inteira.");
  const alocacoes = alocarBaixa(rev, entrada, quantidade, { soConsignado: true });
  const primeiro = alocacoes[0].lote;
  let item = estado.estoqueAcabado.find((i) => i.id === primeiro.estoqueAcabadoId);
  if (!item) {
    // Devolução sempre retorna ao estoque acabado destinado: se o item
    // ainda não existe (ex.: nome antigo importado), cria o destino.
    item = { id: primeiro.estoqueAcabadoId, tipo: primeiro.tipo || "Perfume",
      produto: primeiro.produto, frasco: primeiro.frasco, quantidade: 0,
      custoUnitario: primeiro.custoUnitario || 0,
      precoVenda: primeiro.precoTransferencia || 0,
      valorCustoTotal: 0, valorVendaTotal: 0, status: "disponivel",
      origem: "devolucao_revendedor" };
    estado.estoqueAcabado.push(item);
  }
  const saldoAntes = item.quantidade || 0;
  const custo = arredondarDinheiro(alocacoes.reduce(
    (s, a) => s + (a.lote.custoUnitario || 0) * a.quantidade, 0));
  item.quantidade = saldoAntes + quantidade;
  item.valorCustoTotal = arredondarDinheiro((item.valorCustoTotal || 0) + custo);
  item.valorVendaTotal = arredondarDinheiro((item.precoVenda || 0) * item.quantidade);
  item.status = "disponivel";
  docs.gravar(COLECOES_GESTAO.estoqueAcabado, item);
  for (const a of alocacoes) a.lote.quantidade -= a.quantidade;
  recalcularRevendedor(rev);
  docs.gravar(COLECOES_GESTAO.revendedores, rev);
  const registro = {
    id: entrada.id || gerarId(estado, "DEV-REV", "transferencias"),
    data, revendedorId: rev.id, revendedor: rev.nome,
    estoqueAcabadoId: item.id, produto: item.produto, frasco: item.frasco,
    loteIds: alocacoes.map((a) => a.lote.id),
    quantidade, modalidade: "devolucao", status: "devolvido",
    motivo: String(entrada.motivo || "").trim(),
    usuario: entrada.usuario || "",
  };
  estado.transferencias.push(registro);
  docs.gravar(COLECOES_GESTAO.transferencias, registro);
  movimentar(estado, docs, {
    tipo: "devolucao_revendedor", data, estoqueAcabadoId: item.id,
    produto: item.produto, frasco: item.frasco, quantidade, unidade: "un",
    saldoAntes, saldoDepois: item.quantidade, custo,
    revendedorId: rev.id, revendedor: rev.nome,
    origemTipo: "devolucao_revendedor", origemId: registro.id,
    usuario: entrada.usuario || "",
  });
  auditar(estado, docs, { acao: "devolucao_revendedor", data,
    revendedorId: rev.id, quantidade, usuario: entrada.usuario || "" });
  return { estado, devolucao: registro, revendedor: rev, documentos: docs.lista() };
}

// Acerto/baixa individual: revendedor vendeu (consignado) ou pagou
// (cartão/prazo). Consignado gera venda + recebimento/conta; cartão/prazo
// só baixa saldo (venda já existia). Baixa FIFO ou por lote informado.
export function acertarRevendedor(estadoAtual, entrada = {}) {
  const estado = estadoBase(estadoAtual);
  const docs = coletor();
  const data = dataValida(entrada.data);
  const rev = acharRevendedor(estado, entrada.revendedorId);
  const quantidade = numeroPositivo(entrada.quantidade, "quantidade");
  if (!Number.isInteger(quantidade)) throw new Error("Quantidade deve ser inteira.");
  const alocacoes = alocarBaixa(rev, entrada, quantidade);
  const primeiro = alocacoes[0].lote;
  const forma = normalizarTexto(entrada.formaPagamento || "pix");
  if (!["pix", "dinheiro", "prazo", "cartao"].includes(forma)) {
    throw new Error("Forma do acerto deve ser Pix, dinheiro, prazo ou cartão.");
  }
  const vencimento = ["prazo", "cartao"].includes(forma)
    ? dataValida(entrada.vencimento, "vencimento do acerto") : "";
  const custoItens = arredondarDinheiro(alocacoes.reduce(
    (s, a) => s + (a.lote.custoUnitario || 0) * a.quantidade, 0));
  const total = entrada.precoUnitario !== undefined && entrada.precoUnitario !== ""
    ? arredondarDinheiro(numeroNaoNegativo(entrada.precoUnitario, "preço unitário") * quantidade)
    : arredondarDinheiro(alocacoes.reduce(
        (s, a) => s + (a.lote.precoTransferencia || 0) * a.quantidade, 0));
  const precoUnitario = quantidade ? arredondarDinheiro(total / quantidade) : 0;
  const consignado = (primeiro.modalidade || "consignado") === "consignado";
  if (!consignado && total > (rev.saldoDevedor || 0) + 0.005) {
    throw new Error("Acerto maior que o saldo devedor do revendedor.");
  }
  if (consignado && ["prazo", "cartao"].includes(forma) && rev.limiteCredito > 0 &&
      (rev.saldoDevedor || 0) + total > rev.limiteCredito + 0.005) {
    throw new Error("Acerto acima do limite de crédito do revendedor.");
  }
  if (!consignado && ["prazo", "cartao"].includes(forma)) {
    throw new Error("Saldo de cartão/prazo se acerta com Pix ou dinheiro.");
  }

  for (const a of alocacoes) a.lote.quantidade -= a.quantidade;
  let venda = null;
  if (consignado) {
    venda = {
      id: entrada.vendaId || gerarId(estado, "VEN-REV", "vendas"),
      data, cliente: rev.nome, clienteId: "", revendedorId: rev.id,
      estoqueAcabadoId: primeiro.estoqueAcabadoId, tipoProduto: primeiro.tipo,
      essenciaProduto: primeiro.produto, tamanho: primeiro.frasco, quantidade,
      precoUnitario, precoVenda: total,
      custoUnitario: quantidade ? arredondarDinheiro(custoItens / quantidade) : 0,
      custoItens, lucroBruto: arredondarDinheiro(total - custoItens),
      canalVenda: "Presencial", tipoVenda: "ativa", formaPagamento: forma,
      vencimento, entradaCaixa: ["prazo", "cartao"].includes(forma) ? 0 : total,
      saldo: ["prazo", "cartao"].includes(forma) ? total : 0,
      statusPagamento: ["prazo", "cartao"].includes(forma) ? "Pendente" : "Pago",
      situacaoVenda: "Confirmada", status: "confirmada", operacional: true,
      revendedor: true, origem: "Acerto revendedor consignado",
      loteIds: alocacoes.map((a) => a.lote.id),
      usuario: entrada.usuario || "",
    };
    estado.vendas.push(venda);
    docs.gravar(COLECOES_GESTAO.vendas, venda);
    if (["prazo", "cartao"].includes(forma)) {
      rev.saldoDevedor = arredondarDinheiro((rev.saldoDevedor || 0) + total);
      lancar(estado, docs, {
        tipo: "conta_receber_revendedor", data, vencimento, valor: total,
        status: "aberta", formaPagamento: forma, cliente: rev.nome,
        revendedorId: rev.id, vendaId: venda.id,
        descricao: `Acerto revendedor ${rev.nome} — ${primeiro.produto}`,
        usuario: entrada.usuario || "",
      });
    } else {
      lancar(estado, docs, {
        tipo: "recebimento_revendedor", data, vencimento: data, valor: total,
        status: "recebido", formaPagamento: forma, cliente: rev.nome,
        revendedorId: rev.id, vendaId: venda.id,
        descricao: `Acerto revendedor ${rev.nome} — ${primeiro.produto}`,
        usuario: entrada.usuario || "",
      });
    }
  } else {
    rev.saldoDevedor = arredondarDinheiro((rev.saldoDevedor || 0) - total);
    lancar(estado, docs, {
      tipo: "recebimento_revendedor", data, vencimento: data, valor: total,
      status: "recebido", formaPagamento: forma, cliente: rev.nome,
      revendedorId: rev.id,
      descricao: `Pagamento revendedor ${rev.nome} — ${primeiro.produto}`,
      usuario: entrada.usuario || "",
    });
    let restante = total;
    for (const f of estado.financeiro.filter((x) =>
        x.tipo === "conta_receber_revendedor" && x.revendedorId === rev.id &&
        x.status === "aberta")) {
      if (restante <= 0.005) break;
      const baixa = Math.min(restante, f.valor || 0);
      f.valor = arredondarDinheiro((f.valor || 0) - baixa);
      if (f.valor <= 0.005) { f.valor = 0; f.status = "recebido"; }
      restante = arredondarDinheiro(restante - baixa);
      docs.gravar(COLECOES_GESTAO.financeiro, f);
    }
  }
  recalcularRevendedor(rev);
  docs.gravar(COLECOES_GESTAO.revendedores, rev);
  const registro = {
    id: entrada.id || gerarId(estado, "ACE-REV", "transferencias"),
    data, revendedorId: rev.id, revendedor: rev.nome,
    estoqueAcabadoId: primeiro.estoqueAcabadoId, produto: primeiro.produto,
    frasco: primeiro.frasco, loteIds: alocacoes.map((a) => a.lote.id),
    quantidade, precoUnitario, total, custoItens,
    lucroBruto: consignado ? arredondarDinheiro(total - custoItens) : 0,
    modalidade: "acerto", formaPagamento: forma, vencimento,
    status: "acertado", vendaId: venda ? venda.id : "",
    motivo: String(entrada.motivo || "").trim(),
    usuario: entrada.usuario || "",
  };
  estado.transferencias.push(registro);
  docs.gravar(COLECOES_GESTAO.transferencias, registro);
  movimentar(estado, docs, {
    tipo: "acerto_revendedor", data,
    estoqueAcabadoId: primeiro.estoqueAcabadoId, produto: primeiro.produto,
    frasco: primeiro.frasco, quantidade: -quantidade, unidade: "un",
    custo: custoItens, revendedorId: rev.id, revendedor: rev.nome,
    origemTipo: "acerto_revendedor", origemId: registro.id,
    usuario: entrada.usuario || "",
  });
  auditar(estado, docs, { acao: "acerto_revendedor", data,
    revendedorId: rev.id, quantidade, total, formaPagamento: forma,
    usuario: entrada.usuario || "" });
  return { estado, acerto: registro, venda, revendedor: rev, documentos: docs.lista() };
}

// Amostra do revendedor: marca/desmarca perfume com data de entrega.
// Não baixa estoque acabado; entra no histórico do revendedor.
export function registrarAmostraRevendedor(estadoAtual, entrada = {}) {
  const estado = estadoBase(estadoAtual);
  const docs = coletor();
  const data = dataValida(entrada.data || new Date().toISOString().slice(0, 10));
  const rev = acharRevendedor(estado, entrada.revendedorId);
  const produto = texto(entrada.produto, "produto da amostra");
  const desfazer = normalizarTexto(entrada.acao || "entregar") === "desfazer";
  const idx = rev.amostras.findIndex(
    (a) => normalizarTexto(a.produto) === normalizarTexto(produto));
  if (desfazer) {
    if (idx < 0) throw new Error("Revendedor não tem essa amostra marcada.");
    rev.amostras.splice(idx, 1);
  } else if (idx >= 0) {
    rev.amostras[idx].dataEntrega = data;
  } else {
    rev.amostras.push({ produto, dataEntrega: data });
  }
  recalcularRevendedor(rev);
  docs.gravar(COLECOES_GESTAO.revendedores, rev);
  const registro = {
    id: entrada.id || gerarId(estado, "AMO-REV", "transferencias"),
    data, revendedorId: rev.id, revendedor: rev.nome,
    estoqueAcabadoId: "", produto, frasco: "amostra", quantidade: 1,
    modalidade: desfazer ? "amostra_removida" : "amostra",
    status: desfazer ? "amostra_removida" : "amostra_entregue",
    motivo: String(entrada.motivo || "").trim(),
    usuario: entrada.usuario || "",
  };
  estado.transferencias.push(registro);
  docs.gravar(COLECOES_GESTAO.transferencias, registro);
  auditar(estado, docs, { acao: registro.modalidade, data,
    revendedorId: rev.id, produto, usuario: entrada.usuario || "" });
  return { estado, amostra: registro, revendedor: rev, documentos: docs.lista() };
}

/* ---------------- Despesas e perdas ---------------- */

export function registrarDespesaPerda(estadoAtual, entrada = {}) {
  const estado = estadoBase(estadoAtual);
  const docs = coletor();
  const tipo = normalizarTexto(entrada.tipo);
  if (!["despesa", "perda"].includes(tipo)) throw new Error("Tipo deve ser despesa ou perda.");
  const data = dataValida(entrada.data);
  const categorias = tipo === "despesa" ? CATEGORIAS_DESPESA : CATEGORIAS_PERDA;
  const categoria = categorias.find((c) => normalizarTexto(c) === normalizarTexto(entrada.categoria));
  if (!categoria) throw new Error("Categoria inválida para " + tipo + ".");
  const descricao = texto(entrada.descricao, "descrição");
  let valor = entrada.valor === undefined || entrada.valor === ""
    ? null : arredondarDinheiro(numeroPositivo(entrada.valor, "valor"));

  // Perda de produto acabado: baixa estoque e valor pelo custo se omitido.
  let item = null, quantidade = 0;
  if (entrada.estoqueAcabadoId) {
    item = estado.estoqueAcabado.find((i) => i.id === entrada.estoqueAcabadoId);
    if (!item) throw new Error("Item de estoque acabado não encontrado.");
    quantidade = numeroPositivo(entrada.quantidade, "quantidade da perda");
    if (!Number.isInteger(quantidade) || quantidade > (item.quantidade || 0)) {
      throw new Error("Quantidade da perda maior que o estoque.");
    }
    if (valor === null) valor = arredondarDinheiro((item.custoUnitario || 0) * quantidade);
  }
  if (valor === null) throw new Error("Informe o valor.");
  const status = tipo === "perda" ? "registrada"
    : (normalizarTexto(entrada.status || "pago") === "a_pagar" ? "a_pagar" : "pago");
  const vencimento = status === "a_pagar"
    ? dataValida(entrada.vencimento, "vencimento da despesa") : data;

  if (item) {
    const saldoAntes = item.quantidade || 0;
    item.quantidade = saldoAntes - quantidade;
    item.valorCustoTotal = arredondarDinheiro(
      Math.max(0, (item.valorCustoTotal || 0) - valor));
    item.valorVendaTotal = arredondarDinheiro((item.precoVenda || 0) * item.quantidade);
    item.status = item.quantidade > 0 ? "disponivel" : "esgotado";
    docs.gravar(COLECOES_GESTAO.estoqueAcabado, item);
    movimentar(estado, docs, {
      tipo: "perda_estoque_acabado", data, estoqueAcabadoId: item.id,
      produto: item.produto, frasco: item.frasco, quantidade: -quantidade,
      unidade: "un", saldoAntes, saldoDepois: item.quantidade, custo: valor,
      categoria, origemTipo: "perda", origemId: "",
      usuario: entrada.usuario || "",
    });
  }
  const lancamento = lancar(estado, docs, {
    tipo, data, vencimento, valor, status, categoria, descricao,
    formaPagamento: normalizarTexto(entrada.formaPagamento || ""),
    estoqueAcabadoId: item ? item.id : "", quantidade: quantidade || 0,
    produto: item ? item.produto : "",
    usuario: entrada.usuario || "",
  });
  auditar(estado, docs, { acao: tipo, data, categoria, valor, descricao,
    lancamentoId: lancamento.id, usuario: entrada.usuario || "" });
  return { estado, lancamento, documentos: docs.lista() };
}

/* ---------------- CRM ---------------- */

const cancelada = (v) => v.status === "cancelada" ||
  String(v.situacaoVenda || "").toLowerCase() === "cancelada";

export function historicoCliente(vendas = [], cliente = {}) {
  const nome = normalizarTexto(cliente.nome || cliente);
  const id = cliente.id || cliente.clienteId || "";
  return vendas.filter((v) => !cancelada(v) &&
      ((id && v.clienteId === id) || normalizarTexto(v.cliente) === nome))
    .sort((a, b) => (b.data || "").localeCompare(a.data || ""));
}

// Média de recompra do cliente; sem recompra, só conta os dias desde a compra.
export function lembreteRecompra(vendas = [], cliente = {}, hoje) {
  const historico = historicoCliente(vendas, cliente);
  const datas = [...new Set(historico.map((v) => v.data).filter(Boolean))].sort();
  if (!datas.length) return null;
  let mediaDias = null, base = "sem_recompra";
  if (datas.length > 1) {
    const intervalos = [];
    for (let i = 1; i < datas.length; i++) {
      intervalos.push(Math.round(
        (new Date(datas[i] + "T12:00:00Z") - new Date(datas[i - 1] + "T12:00:00Z")) / 86400000));
    }
    mediaDias = Math.max(1, Math.round(
      intervalos.reduce((s, n) => s + n, 0) / intervalos.length));
    base = "media_do_cliente";
  }
  const ultimaCompra = datas[datas.length - 1];
  const proximaRecompra = mediaDias === null ? null : somarDias(ultimaCompra, mediaDias);
  const hojeIso = hoje || new Date().toISOString().slice(0, 10);
  const diasRestantes = proximaRecompra === null ? null : Math.round(
    (new Date(proximaRecompra + "T12:00:00Z") - new Date(hojeIso + "T12:00:00Z")) / 86400000);
  const diasDesdeUltimaCompra = Math.max(0, Math.round(
    (new Date(hojeIso + "T12:00:00Z") - new Date(ultimaCompra + "T12:00:00Z")) / 86400000));
  // Top 3 produtos do cliente, recalculado das vendas a cada leitura.
  const porProduto = new Map();
  for (const v of historico) {
    const produto = String(v.essenciaProduto || v.produto || "").trim();
    if (!produto) continue;
    const chave = normalizarTexto(produto);
    const atual = porProduto.get(chave) ||
      { produto, quantidade: 0, compras: 0, total: 0 };
    if (atual.produto === atual.produto.toUpperCase() &&
        produto !== produto.toUpperCase()) atual.produto = produto;
    atual.quantidade += Number(v.quantidade) > 0 ? Number(v.quantidade) : 1;
    atual.compras += 1;
    atual.total = arredondarDinheiro(atual.total + (v.precoVenda || 0));
    porProduto.set(chave, atual);
  }
  const top3 = [...porProduto.values()]
    .sort((a, b) => b.quantidade - a.quantidade || b.total - a.total ||
      a.produto.localeCompare(b.produto))
    .slice(0, 3);
  return {
    cliente: cliente.nome || cliente, compras: historico.length,
    datasCompra: datas, ultimaCompra, diasDesdeUltimaCompra, top3,
    mediaDias, base,
    proximaRecompra, diasRestantes,
    status: diasRestantes === null ? "sem_recompra"
      : diasRestantes < 0 ? "vencido" : diasRestantes === 0 ? "hoje" : "futuro",
    totalComprado: arredondarDinheiro(
      historico.reduce((s, v) => s + (v.precoVenda || 0), 0)),
    saldoAberto: arredondarDinheiro(
      historico.reduce((s, v) => s + Math.max(v.saldo || 0, 0), 0)),
  };
}

export function registrarContatoCRM(estadoAtual, entrada = {}) {
  const estado = estadoBase(estadoAtual);
  const docs = coletor();
  const tipo = normalizarTexto(entrada.tipo || "pos-venda");
  if (!TIPOS_CONTATO_CRM.includes(tipo)) throw new Error("Tipo de contato inválido.");
  const contato = {
    id: entrada.id || gerarId(estado, "CRM", "crm"),
    cliente: texto(entrada.cliente, "cliente"),
    clienteId: entrada.clienteId || "",
    data: dataValida(entrada.data), tipo,
    observacao: String(entrada.observacao || "").trim(),
    proximoContato: entrada.proximoContato
      ? dataValida(entrada.proximoContato, "próximo contato") : "",
    usuario: entrada.usuario || "",
  };
  estado.crm.push(contato);
  docs.gravar(COLECOES_GESTAO.crm, contato);
  auditar(estado, docs, { acao: "contato_crm", data: contato.data,
    cliente: contato.cliente, tipo, usuario: entrada.usuario || "" });
  return { estado, contato, documentos: docs.lista() };
}

/* ---------------- Exportação ---------------- */

export function gerarCSV(registros = [], colunas) {
  const cols = colunas && colunas.length ? colunas
    : [...new Set(registros.flatMap((r) => Object.keys(r || {})))];
  const escapar = (v) => {
    if (v === null || v === undefined) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [cols.join(";"),
    ...registros.map((r) => cols.map((c) => escapar(r[c])).join(";"))].join("\r\n");
}

export function backupJSON(dados = {}, geradoEm) {
  return JSON.stringify({
    sistema: "SP Parfum StockFlow", versao: 1,
    geradoEm: geradoEm || new Date().toISOString(), dados,
  }, null, 2);
}
