// SP Parfum StockFlow — primeira versão funcional.
// GitHub Pages (PWA) + Firebase Auth/Firestore (login, permissões,
// dados e sincronização offline). Nenhum dado pessoal embutido no app:
// clientes/vendas/compras entram pelo importador local, só para
// usuário autorizado, e compras históricas NÃO abastecem insumos.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signInWithEmailAndPassword,
  onAuthStateChanged, signOut, setPersistence, browserLocalPersistence,
  EmailAuthProvider, linkWithCredential, updatePassword,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, collection, getDocs, writeBatch,
  enableIndexedDbPersistence, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { parseCSV, toNumber, slug } from "./csv.js";
import { computeKPIs, availableYears } from "./kpi.js";
import { NOMES_SITE } from "./nomes-site.js?v=7";
import { PERFUMES_SP } from "./perfumes-sp.js";
import {
  registrarCompraOperacional, registrarProducao, registrarEnvasamento,
  registrarEntradaManualAcabado,
  registrarVendaOperacional, cancelarVendaOperacional,
  CANAIS_VENDA, TIPOS_VENDA, TIPOS_PRODUTO,
} from "./fluxo.js";
import {
  cadastrarRevendedor, transferirParaRevendedor, devolverDeRevendedor,
  acertarRevendedor, registrarAmostraRevendedor, lotesRevendedor, montarImportacaoRevendedores,
  resumoRevendedor, registrarDespesaPerda, historicoCliente,
  lembreteRecompra, registrarContatoCRM, gerarCSV, backupJSON,
  CATEGORIAS_DESPESA, CATEGORIAS_PERDA, TIPOS_CONTATO_CRM,
} from "./gestao.js?v=5";

const ADMIN_EMAILS = ["patrick.pinheiro00@gmail.com", "negahskf@gmail.com"];
const COL = {
  usuarios: "stockflow_usuarios",
  clientes: "stockflow_clientes",
  vendas: "stockflow_vendas",
  compras: "stockflow_compras",
  comprasItens: "stockflow_compras_itens",
  estoqueAcabado: "stockflow_estoque_acabado",
  insumos: "stockflow_insumos",
  lotesAmbar: "stockflow_lotes_ambar",
  movimentacoes: "stockflow_movimentacoes",
  financeiro: "stockflow_financeiro",
  auditoria: "stockflow_auditoria",
  revendedores: "stockflow_revendedores",
  transferencias: "stockflow_transferencias_revendedor",
  crm: "stockflow_crm",
};
const PERMISSOES = ["dashboard", "clientes", "vendas", "compras", "financeiro", "estoque", "importar", "admin"];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const brl = (v) => v === null || v === undefined ? "—"
  : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBR = (iso) => iso && /^\d{4}-\d{2}-\d{2}/.test(iso)
  ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : (iso || "—");

let auth, db;
let usuario = null;      // usuário do Firebase Auth
let perfil = null;       // documento em stockflow_usuarios
let dados = { clientes: [], vendas: [], compras: [], comprasItens: [],
  estoqueAcabado: [], insumos: [], lotesAmbar: [], movimentacoes: [], financeiro: [],
  revendedores: [], transferencias: [], crm: [] };
let gravacoesPendentes = 0;
let regrasGestaoPendentes = false;
function atualizarSync() {
  const el = $("#sync-label");
  if (!el) return;
  if (!navigator.onLine) {
    el.textContent = "Offline — dados locais" +
      (gravacoesPendentes ? " · " + gravacoesPendentes + " pendente(s) de sincronização" : "");
  } else if (gravacoesPendentes) {
    el.textContent = "Sincronizando… " + gravacoesPendentes + " pendente(s)";
  } else el.textContent = "Sincronizado";
}
let dadosCarregados = false;
let anoSelecionado = new Date().getFullYear();
let rotaAtual = "inicio";
let abaInicial = null;
let filtroTipoEstoque = "";
let tipoDespesaInicial = "";

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; }, 4200);
}

function pode(permissao) {
  if (!perfil) return false;
  if (perfil.admin) return true;
  return perfil.ativo !== false && !!(perfil.permissoes && perfil.permissoes[permissao]);
}

/* ---------------- Firebase / sessão ---------------- */

async function initFirebase() {
  const app = initializeApp(window.SP_FIREBASE_CONFIG);
  auth = getAuth(app);
  db = getFirestore(app);
  try { await enableIndexedDbPersistence(db); } catch (e) { /* várias abas: segue online */ }
  await setPersistence(auth, browserLocalPersistence);
  getRedirectResult(auth).catch((e) => {
    mostrarLogin("Não foi possível entrar com o Google. Tente novamente." +
      (e && e.code ? " (" + e.code + ")" : ""));
  });
  onAuthStateChanged(auth, onAuthChange);
  setInterval(() => { if (usuario && sessaoExpirada()) onAuthChange(usuario); }, 60000);
}

const SESSAO_MS = 24 * 60 * 60 * 1000;
function sessaoExpirada() {
  const inicio = Number(localStorage.getItem("stockflow-login-em") || 0);
  return inicio && Date.now() - inicio > SESSAO_MS;
}
async function onAuthChange(user) {
  if (user && sessaoExpirada()) {
    localStorage.removeItem("stockflow-login-em");
    await signOut(auth).catch(() => {});
    mostrarLogin("Sessão de 24 horas encerrada. Entre novamente.");
    return;
  }
  if (user && !localStorage.getItem("stockflow-login-em")) {
    localStorage.setItem("stockflow-login-em", String(Date.now()));
  }
  usuario = user;
  $("#auth-loading").hidden = true;
  if (!user) { localStorage.removeItem("stockflow-login-em"); mostrarLogin(); return; }
  try {
    perfil = await carregarPerfil(user);
  } catch (e) {
    mostrarLogin("Não foi possível verificar seu acesso. Tente novamente." + (e && e.code ? " (" + e.code + ")" : ""));
    return;
  }
  if (!perfil) {
    const emailTentado = user.email || "sem e-mail";
    await signOut(auth).catch(() => {});
    mostrarLogin("Acesso restrito: " + emailTentado +
      " ainda não foi autorizado no StockFlow.");
    return;
  }
  $("#auth-screen").hidden = true;
  $("#app").hidden = false;
  $("#user-label").textContent = perfil.nome || user.email;
  montarNavegacao();
  await carregarDados();
  navegar(rotaAtual);
}

// Administrador entra direto (e cria o próprio perfil na primeira vez).
// Equipe precisa de documento ativo em stockflow_usuarios com permissões.
async function carregarPerfil(user) {
  const ref = doc(db, COL.usuarios, user.uid);
  const snap = await getDoc(ref);
  if (ADMIN_EMAILS.includes(String(user.email || "").toLowerCase())) {
    const base = {
      email: user.email, nome: user.displayName || "Patrick", ativo: true,
      admin: true,
      permissoes: Object.fromEntries(PERMISSOES.map((p) => [p, true])),
    };
    if (!snap.exists()) await setDoc(ref, { ...base, criadoEm: serverTimestamp() });
    return { uid: user.uid, ...(snap.exists() ? snap.data() : base), admin: true };
  }
  if (!snap.exists()) return null;
  const p = snap.data();
  if (p.ativo === false) return null;
  return { uid: user.uid, ...p };
}

function mostrarLogin(mensagem) {
  $("#app").hidden = true;
  $("#auth-screen").hidden = false;
  const box = $("#auth-message");
  if (mensagem) { box.textContent = mensagem; box.hidden = false; }
  else box.hidden = true;
}

async function carregarDados() {
  $("#sync-label").textContent = "Carregando dados…";
  const ler = async (nome, permitido) => {
    if (!permitido) return [];
    const snap = await getDocs(collection(db, nome));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  };
  const lerSeguro = async (nome, permitido) => {
    try { return await ler(nome, permitido); }
    catch (e) { regrasGestaoPendentes = true; return []; }
  };
  try {
    [dados.clientes, dados.vendas, dados.compras, dados.comprasItens,
     dados.estoqueAcabado, dados.insumos, dados.lotesAmbar,
     dados.movimentacoes, dados.financeiro, dados.revendedores,
     dados.transferencias, dados.crm] = await Promise.all([
      ler(COL.clientes, pode("clientes") || pode("dashboard") || pode("vendas")),
      ler(COL.vendas, pode("vendas") || pode("dashboard") || pode("financeiro")),
      ler(COL.compras, pode("compras") || pode("dashboard") || pode("financeiro")),
      ler(COL.comprasItens, pode("compras")),
      ler(COL.estoqueAcabado, pode("estoque") || pode("dashboard") || pode("vendas")),
      ler(COL.insumos, pode("estoque") || pode("compras") || pode("dashboard")),
      ler(COL.lotesAmbar, pode("estoque") || pode("dashboard")),
      ler(COL.movimentacoes, pode("estoque") || pode("compras") || pode("vendas") ||
        pode("financeiro") || pode("dashboard")),
      ler(COL.financeiro, pode("financeiro") || pode("dashboard") ||
        pode("compras") || pode("vendas")),
      lerSeguro(COL.revendedores, pode("vendas") || pode("dashboard") || pode("financeiro")),
      lerSeguro(COL.transferencias, pode("vendas") || pode("dashboard") || pode("financeiro")),
      lerSeguro(COL.crm, pode("clientes") || pode("dashboard")),
    ]);
    dadosCarregados = true;
    atualizarSync();
  } catch (e) {
    $("#sync-label").textContent = "Erro ao carregar dados";
    toast("Erro ao carregar dados. Verifique sua permissão e conexão.");
  }
  montarAnos();
}

function montarAnos() {
  const anos = availableYears(dados.vendas, dados.compras);
  if (!anos.length) anos.push(new Date().getFullYear());
  if (!anos.includes(anoSelecionado)) anoSelecionado = anos[0];
  $("#year-select").innerHTML = anos.map((a) =>
    `<option value="${a}"${a === anoSelecionado ? " selected" : ""}>${a}</option>`).join("");
}

/* ---------------- Fluxo operacional ----------------
   A lógica pura fica em fluxo.js; aqui só montamos o estado a partir
   do que foi carregado, executamos e gravamos os documentos em lote. */

const hojeISO = () => new Date().toLocaleDateString("en-CA");
const idOperacional = (prefixo) =>
  prefixo + "-" + Date.now().toString(36).toUpperCase() + "-" +
  Math.random().toString(36).slice(2, 6).toUpperCase();

function estadoFluxo() {
  return {
    clientes: dados.clientes,
    insumos: dados.insumos, lotesAmbar: dados.lotesAmbar,
    estoqueAcabado: dados.estoqueAcabado, compras: dados.compras,
    vendas: dados.vendas, financeiro: dados.financeiro,
    movimentacoes: dados.movimentacoes, auditoria: [], envasamentos: [],
    revendedores: dados.revendedores, transferencias: dados.transferencias,
    crm: dados.crm,
  };
}

let executandoFluxo = false;
async function executarFluxo(funcao, entrada, mensagemOk) {
  if (executandoFluxo) { toast("Aguarde a operação anterior concluir."); return null; }
  executandoFluxo = true;
  try {
    await carregarDados();
    const resultado = funcao(estadoFluxo(),
      { ...entrada, usuario: usuario ? usuario.email : "" });
    const batch = writeBatch(db);
    for (const docu of resultado.documentos) {
      batch.set(doc(db, docu.colecao, docu.id),
        { ...docu.dados, atualizadoEm: serverTimestamp() }, { merge: true });
    }
    gravacoesPendentes++; atualizarSync();
    try { await batch.commit(); } finally { gravacoesPendentes--; atualizarSync(); }
    toast(mensagemOk);
    await carregarDados();
    navegar(rotaAtual);
    return resultado;
  } catch (e) {
    toast(e.message || "Não foi possível concluir.");
    return null;
  } finally { executandoFluxo = false; }
}

function campoData(id, rotulo) {
  return `<label>${rotulo}<input id="${id}" type="date" value="${hojeISO()}"></label>`;
}

/* ---------------- Navegação ---------------- */

// Menu no mesmo modelo do Base44: lateral agrupado + rodapé mobile.
const ROTAS = [
  { id: "inicio", rotulo: "Dashboard", icone: "▦", grupo: "PRINCIPAL", permissao: "dashboard", tela: "inicio" },
  { id: "insumos", rotulo: "Insumos", icone: "⬢", grupo: "ESTOQUE", permissao: "estoque", tela: "estoque", aba: "insumos" },
  { id: "movimentacoes", rotulo: "Movimentações", icone: "⇄", grupo: "ESTOQUE", permissao: "estoque", tela: "estoque", aba: "movimentacoes" },
  { id: "pedidos", rotulo: "Pedidos de Compra", icone: "🛒", grupo: "ESTOQUE", permissao: "compras", tela: "compras" },
  { id: "fornecedores", rotulo: "Fornecedores", icone: "🚚", grupo: "ESTOQUE", permissao: "compras", tela: "fornecedores" },
  { id: "producao", rotulo: "Produção", icone: "◷", grupo: "FABRICAÇÃO", permissao: "estoque", pai: true },
  { id: "producao-perfume", rotulo: "Perfumes", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "producao", tipo: "perfume", filhoDe: "producao" },
  { id: "producao-hidratante", rotulo: "Hidratantes", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "producao", tipo: "hidratante", filhoDe: "producao" },
  { id: "producao-body", rotulo: "Body Splash", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "producao", tipo: "body splash", filhoDe: "producao" },
  { id: "ambar", rotulo: "Estoque Âmbar", icone: "💧", grupo: "FABRICAÇÃO", permissao: "estoque", pai: true },
  { id: "ambar-perfume", rotulo: "Perfumes", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "ambar", tipo: "perfume", filhoDe: "ambar" },
  { id: "ambar-hidratante", rotulo: "Hidratantes", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "ambar", tipo: "hidratante", filhoDe: "ambar" },
  { id: "ambar-body", rotulo: "Body Splash", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "ambar", tipo: "body splash", filhoDe: "ambar" },
  { id: "envasamento", rotulo: "Envasamento", icone: "🍸", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "envase" },
  { id: "estoque", rotulo: "Estoque", icone: "🏪", grupo: "FABRICAÇÃO", permissao: "estoque", pai: true },
  { id: "estoque-perfume", rotulo: "Perfumes", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "acabado", tipo: "perfume", filhoDe: "estoque" },
  { id: "estoque-hidratante", rotulo: "Hidratantes", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "acabado", tipo: "hidratante", filhoDe: "estoque" },
  { id: "estoque-body", rotulo: "Body Splash", grupo: "FABRICAÇÃO", permissao: "estoque", tela: "estoque", aba: "acabado", tipo: "body splash", filhoDe: "estoque" },
  { id: "clientes", rotulo: "Clientes", icone: "👥", grupo: "COMERCIAL", permissao: "clientes", tela: "clientes" },
  { id: "vendas", rotulo: "Vendas", icone: "💵", grupo: "COMERCIAL", permissao: "vendas", tela: "vendas" },
  { id: "revendedores", rotulo: "Revendedores", icone: "👤", grupo: "COMERCIAL", permissao: "vendas", tela: "revendedores" },
  { id: "transferencias", rotulo: "Transferências", icone: "⇄", grupo: "COMERCIAL", permissao: "vendas", tela: "revendedores", aba: "historico" },
  { id: "financeiro", rotulo: "Financeiro", icone: "$", grupo: "FINANCEIRO", permissao: "financeiro", tela: "financeiro" },
  { id: "despesas", rotulo: "Despesas", icone: "🧾", grupo: "FINANCEIRO", permissao: "financeiro", tela: "financeiro", aba: "despesa", despesa: "despesa" },
  { id: "perdas", rotulo: "Perdas", icone: "⚠", grupo: "FINANCEIRO", permissao: "financeiro", tela: "financeiro", aba: "despesa", despesa: "perda" },
  { id: "cobrancas", rotulo: "Cobranças", icone: "🤲", grupo: "FINANCEIRO", permissao: "financeiro", tela: "financeiro", aba: "receber" },
  { id: "crm", rotulo: "CRM Clientes", icone: "🎧", grupo: "FINANCEIRO", permissao: "clientes", tela: "clientes", aba: "recompra" },
  { id: "conta", rotulo: "Minha Conta", icone: "◉", permissao: null, tela: "conta" },
  { id: "exportar", rotulo: "Backup e exportação", permissao: "dashboard", tela: "exportar", oculta: true },
  { id: "importar", rotulo: "Importar dados", permissao: "importar", tela: "importar", oculta: true },
  { id: "permissoes", rotulo: "Permissões", permissao: "admin", tela: "permissoes", oculta: true },
];
const RODAPE = [
  ["inicio", "Início", "⌂"], ["vendas", "Vendas", "▤"],
  ["insumos", "Insumos", "⬢"], ["financeiro", "Financeiro", "$"],
  ["conta", "Perfil", "◉"],
];

function montarNavegacao() {
  $("#bottom-nav").innerHTML = RODAPE.map(([id, rotulo, icone]) =>
    `<button type="button" data-rota="${id}"><span class="nav-icone">${icone}</span>${rotulo}</button>`).join("");
  const visiveis = ROTAS.filter((r) => r.grupo && !r.oculta &&
    (!r.permissao || pode(r.permissao)));
  let html = "", grupoAtual = "";
  for (const r of visiveis) {
    if (r.grupo !== grupoAtual) {
      grupoAtual = r.grupo;
      html += `<div class="nav-grupo">${grupoAtual}</div>`;
    }
    if (r.pai) {
      html += `<button type="button" class="nav-pai" data-pai="${r.id}">
        <span class="nav-icone">${r.icone}</span>${r.rotulo}<span class="nav-seta">›</span></button>
        <div class="nav-filhos" data-filhos="${r.id}" hidden>`;
    } else if (r.filhoDe) {
      html += `<button type="button" class="nav-filho" data-rota="${r.id}">${r.rotulo}</button>`;
      const proxima = visiveis[visiveis.indexOf(r) + 1];
      if (!proxima || proxima.filhoDe !== r.filhoDe) html += "</div>";
    } else {
      html += `<button type="button" data-rota="${r.id}">
        <span class="nav-icone">${r.icone || ""}</span>${r.rotulo}</button>`;
    }
  }
  $("#sidebar-nav").innerHTML = html;
  document.querySelectorAll("[data-rota]").forEach((b) =>
    b.addEventListener("click", () => navegar(b.dataset.rota)));
  document.querySelectorAll("[data-pai]").forEach((b) =>
    b.addEventListener("click", () => {
      const filhos = document.querySelector('[data-filhos="' + b.dataset.pai + '"]');
      if (filhos) filhos.hidden = !filhos.hidden;
      b.classList.toggle("aberto", filhos && !filhos.hidden);
    }));
}

function navegar(rota) {
  rotaAtual = rota;
  document.body.classList.remove("menu-aberto");
  const def = ROTAS.find((r) => r.id === rota) || ROTAS[0];
  document.querySelectorAll("[data-rota]").forEach((b) =>
    b.classList.toggle("active", b.dataset.rota === rota));
  if (def.filhoDe) {
    const filhos = document.querySelector('[data-filhos="' + def.filhoDe + '"]');
    if (filhos) filhos.hidden = false;
    const pai = document.querySelector('[data-pai="' + def.filhoDe + '"]');
    if (pai) pai.classList.add("aberto");
  }
  $("#view-title").textContent = def.rotulo;
  abaInicial = def.aba || null;
  filtroTipoEstoque = def.tipo || "";
  tipoDespesaInicial = def.despesa || "";
  const view = $("#view");
  const telas = {
    inicio: telaDashboard, vendas: telaVendas, estoque: telaEstoque,
    financeiro: telaFinanceiro, conta: telaMais, clientes: telaClientes,
    compras: telaCompras, fornecedores: telaFornecedores,
    importar: telaImportar, permissoes: telaPermissoes,
    revendedores: telaRevendedores, exportar: telaExportar,
  };
  (telas[def.tela] || telaDashboard)(view);
  view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

// Abas no topo da página: cada bloco tem data-aba; só a aba ativa aparece.
function aplicarAbas(view, abas) {
  const presentes = abas.filter(([id]) => view.querySelector('[data-aba="' + id + '"]'));
  if (presentes.length < 2) return;
  const barra = document.createElement("div");
  barra.className = "tabs";
  barra.innerHTML = presentes.map(([id, rotulo], i) =>
    `<button type="button" data-aba-btn="${id}" class="${i === 0 ? "active" : ""}">${rotulo}</button>`).join("");
  view.prepend(barra);
  const mostrar = (id) => {
    view.querySelectorAll("[data-aba]").forEach((el) => { el.hidden = el.dataset.aba !== id; });
    barra.querySelectorAll("[data-aba-btn]").forEach((b) =>
      b.classList.toggle("active", b.dataset.abaBtn === id));
  };
  barra.querySelectorAll("[data-aba-btn]").forEach((b) =>
    b.addEventListener("click", () => mostrar(b.dataset.abaBtn)));
  const inicial = presentes.some(([id]) => id === abaInicial)
    ? abaInicial : presentes[0][0];
  abaInicial = null;
  mostrar(inicial);
}

function semDados(texto) {
  return `<div class="empty">${esc(texto)}</div>`;
}

function kpiCard(rotulo, valor, nota, pendente) {
  return `<div class="card${pendente ? " kpi-pending" : ""}">
    <div class="kpi-label">${esc(rotulo)}</div>
    <div class="kpi-value">${pendente ? "Aguardando dados" : esc(valor)}</div>
    ${nota ? `<div class="kpi-note${nota.alerta ? " alert" : ""}">${esc(nota.texto || nota)}</div>` : ""}
  </div>`;
}

/* ---------------- Dashboard ---------------- */

function telaDashboard(view) {
  if (!dadosCarregados) { view.innerHTML = semDados("Carregando…"); return; }
  if (!dados.vendas.length && !dados.compras.length) {
    view.innerHTML = `<div class="alert-box"><strong>Nenhum dado importado ainda.</strong>
      ${pode("importar") ? 'Use <em>Minha Conta → Importar dados</em> para cadastrar clientes, vendas e o histórico de compras.' : "Peça ao administrador para importar a base."}</div>`;
    return;
  }
  const k = computeKPIs(dados, anoSelecionado);
  const maxMes = Math.max(...k.meses.map((m) => m.faturamento), 1);
  const mesesNomes = ["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"];
  view.innerHTML = `
    <div class="kpi-grid" data-aba="resumo">
      ${kpiCard("Faturamento " + k.ano, brl(k.faturamento), "gráfico na aba Gráficos")}
      ${kpiCard("Recebido " + k.ano, brl(k.recebido), "entrada de caixa registrada")}
      ${kpiCard("Vendas " + k.ano, String(k.numeroVendas),
        k.ticketMedio ? "ticket médio " + brl(k.ticketMedio) : "")}
      ${kpiCard("A receber (clientes)", brl(k.aReceberClientes),
        k.vendasAbertas ? { texto: k.vendasAbertas + " venda(s) com saldo aberto", alerta: true } : "sem saldo aberto")}
      ${k.lucroBruto === null
        ? kpiCard("Lucro bruto / líquido", null, "sem vendas no ano", true)
        : kpiCard("Lucro bruto / líquido", brl(k.lucroBruto) + " / " + brl(k.lucroLiquido),
            k.vendasComCusto + " venda(s)" +
            (k.vendasCustoEstimado ? " · " + k.vendasCustoEstimado + " com custo do Base44" : "") +
            (k.margemLiquida !== null ? " · margem " + Math.round(k.margemLiquida * 100) + "%" : ""))}
      ${dados.estoqueAcabado.length
        ? kpiCard("Estoque acabado", dados.estoqueAcabado.reduce((s, i) => s + (i.quantidade || 0), 0) + " un",
            brl(dados.estoqueAcabado.reduce((s, i) => s + (i.valorCustoTotal || 0), 0)) + " a custo")
        : kpiCard("Estoque acabado", null, "importe estoque-acabado.csv", true)}
    </div>
    <div class="kpi-grid" data-aba="detalhes" style="margin-top:10px">
      ${kpiCard("A receber (revendedores)", brl(k.aReceberRevendedores || 0),
        dados.revendedores.length + " revendedor(es) cadastrado(s)")}
      ${kpiCard("Clientes novos " + k.ano, String(k.clientesNovos),
        k.taxaRecompra !== null ? "recompra " + Math.round(k.taxaRecompra * 100) + "% de " + k.totalClientes + " clientes" : "")}
      ${kpiCard("Descontos em compras " + k.ano, brl(k.descontosCompras),
        k.numeroCompras + " compra(s) · fretes " + brl(k.fretesCompras))}
      ${kpiCard("Valor em insumos", brl(k.valorInsumos),
        dados.insumos.length ? dados.insumos.length + " insumo(s) cadastrado(s)" : "nenhum insumo em estoque")}
      ${k.giroSemestre === null
        ? kpiCard("Giro de estoque (semestre)", null, "estoque acabado zerado", true)
        : kpiCard("Giro de estoque (semestre)", k.giroSemestre.toFixed(2).replace(".", ",") + "x",
            "custo vendido no semestre " + brl(k.custoSemestre) + " ÷ estoque " + brl(k.estoqueAcabadoValor))}
      ${dados.estoqueAcabado.length
        ? kpiCard("Abaixo do mínimo (5)", String(dados.estoqueAcabado.filter((i) => (i.quantidade || 0) < 5).length), "produtos acabados")
        : kpiCard("Abaixo do mínimo", null, "depende do estoque acabado", true)}
      ${kpiCard("Perdas " + k.ano, brl(k.perdasAno),
        k.perdasAno ? "lançadas no financeiro" : "sem perdas no período")}
      ${kpiCard("Recebido por forma", brl(k.recebidoPorForma.pix + k.recebidoPorForma.dinheiro + k.recebidoPorForma.prazo), "Pix " + brl(k.recebidoPorForma.pix) + " · dinheiro " + brl(k.recebidoPorForma.dinheiro) + " · prazo " + brl(k.recebidoPorForma.prazo) + " · sem forma " + brl(k.recebidoPorForma.naoInformado))}
    </div>

    <section class="section" data-aba="graficos"><h2>Vendas por tipo e canal · ${k.ano}</h2>
      <div class="card"><p>Ativa ${k.vendasPorTipo.ativa} · Receptiva ${k.vendasPorTipo.receptiva} · Recompra ${k.vendasPorTipo.recompra}</p>
      <p>${Object.entries(k.vendasPorCanal).map(([c,n]) => esc(c) + " " + n).join(" · ")}</p></div>
    </section>

    <section class="section" data-aba="graficos"><h2>Faturamento mês a mês · ${k.ano}</h2>
      <div class="card"><div class="bars">
        ${k.meses.map((m) => `<div class="bar-col" title="${mesesNomes[m.mes - 1]}: ${brl(m.faturamento)}">
          <div class="bar${m.faturamento === maxMes && maxMes > 0 ? " peak" : ""}"
               style="height:${Math.max(2, Math.round(m.faturamento / maxMes * 100))}%"></div>
          <span class="bar-label">${mesesNomes[m.mes - 1]}</span></div>`).join("")}
      </div></div>
    </section>

    <section class="section" data-aba="resumo"><h2>Ações rápidas</h2>
      <div class="quick">
        <button type="button" class="primary" data-ir="vendas">Vendas</button>
        <button type="button" data-ir="clientes">Clientes</button>
        <button type="button" data-ir="pedidos">Compras</button>
        <button type="button" data-ir="financeiro">Financeiro</button>
      </div>
    </section>

    <section class="section" data-aba="ranking"><h2>Mais vendidos · ${k.ano}</h2>
      <div class="card">${k.ranking.length
        ? `<ol class="rank">${k.ranking.map((r) =>
            `<li><span>${esc(r.nome)}</span><span>${r.quantidade} · ${brl(r.valor)}</span></li>`).join("")}</ol>`
        : semDados("Sem vendas neste ano.")}</div>
    </section>`;
  view.querySelectorAll("[data-ir]").forEach((b) =>
    b.addEventListener("click", () => navegar(b.dataset.ir)));
  aplicarAbas(view, [["resumo", "Resumo"], ["detalhes", "Detalhes"],
    ["graficos", "Gráficos"], ["ranking", "Mais vendidos"]]);
}

/* ---------------- Vendas ---------------- */

function badgePagamento(v) {
  const s = (v.statusPagamento || "").toLowerCase();
  const cls = s === "pago" ? "ok" : (s === "pendente" ? "warn" : "");
  return v.statusPagamento ? `<span class="badge ${cls}">${esc(v.statusPagamento)}</span>` : "";
}

function telaVendas(view) {
  const situacoes = [...new Set(dados.vendas.map((v) => v.situacaoVenda).filter(Boolean))].sort();
  const comSaldo = dados.estoqueAcabado.filter((i) => (i.quantidade || 0) > 0);
  const formVenda = pode("vendas") ? `
    <section class="section" style="margin-top:0" data-aba="nova"><h2>Nova venda</h2>
    <form id="form-venda" class="card form-grid">
      <label>Estoque acabado
        <select id="nv-tipo-estoque">
          <option value="perfume">Perfumes</option>
          <option value="hidratante">Hidratantes</option>
          <option value="body splash">Body Splash</option>
          <option value="aromatizador">Aromatizadores</option>
        </select></label>
      <label>Buscar produto<input id="nv-busca-produto" type="search"
        placeholder="Digite para filtrar…"></label>
      <label>Produto (com saldo)
        <select id="nv-item" required></select></label>
      <label>Cliente<input id="nv-cliente" autocomplete="off" required
        placeholder="Digite e escolha na lista…">
        <span id="nv-cliente-lista" class="sugestoes" hidden></span></label>
      <div id="nv-novo-cliente" class="form-wide alert-box" hidden>
        Cliente novo: será cadastrado ao confirmar a venda.
        <label style="margin-top:8px">WhatsApp (opcional)
          <input id="nv-cliente-contato" type="tel" placeholder="(85) 9…"></label>
      </div>
      ${campoData("nv-data", "Data")}
      <label>Quantidade<input id="nv-qtd" type="number" min="1" step="1" value="1" required></label>
      <label>Preço unitário (R$)<input id="nv-preco" type="number" min="0" step="0.01" required></label>
      <label>Canal<select id="nv-canal">${CANAIS_VENDA.map((c) =>
        `<option${c === "Presencial" ? " selected" : ""}>${c}</option>`).join("")}</select></label>
      <label>Tipo<select id="nv-tipo">${TIPOS_VENDA.map((t) =>
        `<option value="${t}">${t}</option>`).join("")}</select></label>
      <label>Forma de pagamento<select id="nv-forma">
        <option value="pix">Pix</option><option value="dinheiro">Dinheiro</option>
        <option value="prazo">Prazo</option></select></label>
      <label>Vencimento (prazo)<input id="nv-vencimento" type="date"></label>
      <button class="btn btn-gold" type="submit">Confirmar venda (baixa o estoque)</button>
    </form></section>` : "";
  view.innerHTML = formVenda + `
    <div class="toolbar" data-aba="lista">
      <label>Buscar<input id="v-busca" type="search" placeholder="Cliente, essência…"></label>
      <label>Ano<select id="v-ano"><option value="">Todos</option>
        ${availableYears(dados.vendas, []).map((a) => `<option>${a}</option>`).join("")}</select></label>
      <label>Pagamento<select id="v-pag"><option value="">Todos</option>
        <option>Pago</option><option>Pendente</option></select></label>
      <label>Situação<select id="v-sit"><option value="">Todas</option>
        ${situacoes.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label>
    </div>
    <div class="totals" id="v-totais" data-aba="lista"></div>
    <div class="list" id="v-lista" data-aba="lista"></div>`;
  const render = () => {
    const busca = $("#v-busca").value.toLowerCase();
    const ano = $("#v-ano").value, pag = $("#v-pag").value, sit = $("#v-sit").value;
    const lista = dados.vendas
      .filter((v) => (!ano || (v.data || "").startsWith(ano))
        && (!pag || v.statusPagamento === pag)
        && (!sit || v.situacaoVenda === sit)
        && (!busca || (v.cliente + " " + v.essenciaProduto).toLowerCase().includes(busca)))
      .sort((a, b) => (b.data || "").localeCompare(a.data || ""));
    const total = lista.reduce((s, v) => s + (v.precoVenda || 0), 0);
    const saldo = lista.reduce((s, v) => s + Math.max(v.saldo || 0, 0), 0);
    $("#v-totais").innerHTML =
      `<span><strong>${lista.length}</strong> venda(s)</span>
       <span>Total <strong>${brl(total)}</strong></span>
       <span>Saldo aberto <strong>${brl(saldo)}</strong></span>`;
    $("#v-lista").innerHTML = lista.slice(0, 300).map((v) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(v.cliente)}${badgePagamento(v)}</span>
        <span class="row-value">${brl(v.precoVenda)}</span></div>
        <div class="row-sub">${dataBR(v.data)} · ${esc(v.tipoProduto)} · ${esc(v.essenciaProduto)} · ${esc(v.tamanho)}
          ${v.quantidade ? "· " + v.quantidade + " un" : ""}
          ${v.canalVenda ? "· " + esc(v.canalVenda) : ""}
          ${v.tipoVenda ? "· " + esc(v.tipoVenda) : ""}
          ${v.formaPagamento ? "· " + esc(v.formaPagamento) : ""}
          ${v.situacaoVenda ? "· " + esc(v.situacaoVenda) : ""}
          ${v.saldo > 0.005 ? "· saldo " + brl(v.saldo) : ""}
          ${typeof v.lucroBruto === "number" && v.status !== "cancelada"
            ? "· lucro " + brl(v.lucroBruto) : ""}</div>
        ${v.operacional && v.status !== "cancelada" && pode("vendas")
          ? `<p style="margin:8px 0 0"><button type="button" class="btn btn-ghost"
              data-cancelar-venda="${esc(v.id)}">Cancelar venda (estornar)</button></p>` : ""}
      </article>`).join("") || semDados("Nenhuma venda encontrada.");
    view.querySelectorAll("[data-cancelar-venda]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!confirm("Cancelar esta venda? Estoque e financeiro serão estornados, sem apagar o histórico.")) return;
        await executarFluxo(cancelarVendaOperacional,
          { vendaId: b.dataset.cancelarVenda, data: hojeISO() },
          "Venda cancelada com estorno.");
      }));
  };
  ["v-busca", "v-ano", "v-pag", "v-sit"].forEach((id) =>
    $("#" + id).addEventListener("input", render));
  render();
  const form = $("#form-venda");
  if (form) {
    const semAcento = (t) => String(t || "").normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const renderProdutos = () => {
      const tipo = $("#nv-tipo-estoque").value;
      const busca = semAcento($("#nv-busca-produto").value);
      const atual = $("#nv-item").value;
      const itens = comSaldo
        .filter((i) => String(i.tipo || "").toLowerCase() === tipo &&
          (!busca || semAcento(i.produto + " " + i.frasco).includes(busca)))
        .sort((a, b) => (a.produto + a.frasco).localeCompare(b.produto + b.frasco));
      $("#nv-item").innerHTML = `<option value="">Selecione…</option>` +
        itens.map((i) => `<option value="${esc(i.id)}" data-preco="${i.precoVenda || 0}">
          ${esc(i.produto)} · ${esc(i.frasco)} · ${i.quantidade} un</option>`).join("");
      if (itens.some((i) => i.id === atual)) $("#nv-item").value = atual;
    };
    renderProdutos();
    $("#nv-tipo-estoque").addEventListener("change", renderProdutos);
    $("#nv-busca-produto").addEventListener("input", renderProdutos);
    $("#nv-item").addEventListener("change", (ev) => {
      const opt = ev.target.selectedOptions[0];
      if (opt && opt.dataset.preco) $("#nv-preco").value = opt.dataset.preco;
    });
    const caixaSugestoes = $("#nv-cliente-lista");
    const atualizarCliente = () => {
      const texto = $("#nv-cliente").value.trim();
      const busca = semAcento(texto);
      const exato = dados.clientes.some((c) => semAcento(c.nome) === busca);
      const sugestoes = busca.length < 1 ? [] : dados.clientes
        .filter((c) => semAcento(c.nome).includes(busca) && semAcento(c.nome) !== busca)
        .sort((a, b) => a.nome.localeCompare(b.nome)).slice(0, 8);
      caixaSugestoes.innerHTML = sugestoes.map((c) =>
        `<button type="button" data-cliente="${esc(c.nome)}">${esc(c.nome)}</button>`).join("");
      caixaSugestoes.hidden = !sugestoes.length;
      caixaSugestoes.querySelectorAll("[data-cliente]").forEach((b) =>
        b.addEventListener("click", () => {
          $("#nv-cliente").value = b.dataset.cliente;
          atualizarCliente();
        }));
      $("#nv-novo-cliente").hidden = !(texto.length >= 2 && !exato);
    };
    $("#nv-cliente").addEventListener("input", atualizarCliente);
    $("#nv-cliente").addEventListener("blur", () =>
      setTimeout(() => { caixaSugestoes.hidden = true; }, 200));
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const clienteNome = $("#nv-cliente").value.trim();
      const cliente = dados.clientes.find((c) =>
        c.nome.toLowerCase() === clienteNome.toLowerCase());
      await executarFluxo(registrarVendaOperacional, {
        id: idOperacional("VEN-OP"), data: $("#nv-data").value,
        cliente: clienteNome, clienteId: cliente ? cliente.id : idOperacional("CLI"),
        criarCliente: !cliente,
        clienteContato: $("#nv-cliente-contato") ? $("#nv-cliente-contato").value : "",
        estoqueAcabadoId: $("#nv-item").value,
        quantidade: Number($("#nv-qtd").value),
        precoUnitario: Number($("#nv-preco").value),
        canal: $("#nv-canal").value, tipoVenda: $("#nv-tipo").value,
        formaPagamento: $("#nv-forma").value,
        vencimento: $("#nv-vencimento").value,
      }, "Venda confirmada e estoque baixado.");
    });
  }
  aplicarAbas(view, [["lista", "Vendas"], ["nova", "+ Nova venda"]]);
}

/* ---------------- Clientes ---------------- */

function textoDiasRecompra(l) {
  if (l.diasRestantes > 0) return "recompra em " + l.diasRestantes + " dia(s)";
  if (l.diasRestantes === 0) return "recompra hoje";
  return "recompra vencida há " + Math.abs(l.diasRestantes) + " dia(s)";
}

function telaClientes(view) {
  const lembretes = dados.clientes
    .map((c) => lembreteRecompra(dados.vendas, c, hojeISO()))
    .filter(Boolean)
    .sort((a, b) => (a.diasRestantes ?? 99999) - (b.diasRestantes ?? 99999));
  const devidos = lembretes.filter((l) => l.diasRestantes !== null && l.diasRestantes <= 0);
  const contatos = [...dados.crm]
    .sort((a, b) => (b.data || "").localeCompare(a.data || "")).slice(0, 30);
  view.innerHTML = `
    <section class="section" style="margin-top:0" data-aba="recompra"><h2>CRM — recompra</h2>
    <div class="list">${devidos.slice(0, 30).map((l) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(l.cliente)}
          <span class="badge warn">${l.status === "hoje" ? "recomprar hoje" : "vencido há " + Math.abs(l.diasRestantes) + " dia(s)"}</span></span>
        <span class="row-value">${brl(l.totalComprado)}</span></div>
        <div class="row-sub">última compra há ${l.diasDesdeUltimaCompra} dia(s) (${dataBR(l.ultimaCompra)}) ·
          média de recompra ${l.mediaDias} dia(s) (do cliente) ·
          ${textoDiasRecompra(l)} (${dataBR(l.proximaRecompra)})
          ${l.saldoAberto > 0.005 ? "· saldo " + brl(l.saldoAberto) : ""}
          ${l.top3.length ? `<br>Top 3: ${l.top3.map((t, i) =>
            `${i + 1}. ${esc(t.produto)} (${t.quantidade}x)`).join(" · ")}` : ""}</div>
      </article>`).join("") || semDados("Nenhuma recompra vencida.")}</div></section>
    <section class="section" data-aba="posvenda"><h2>Registrar pós-venda / contato</h2>
    <form id="form-crm" class="card form-grid">
      <label>Cliente<input id="crm-cliente" list="crm-clientes" required>
        <datalist id="crm-clientes">${dados.clientes.map((c) =>
          `<option value="${esc(c.nome)}">`).join("")}</datalist></label>
      ${campoData("crm-data", "Data")}
      <label>Tipo<select id="crm-tipo">${TIPOS_CONTATO_CRM.map((t) =>
        `<option value="${t}">${t}</option>`).join("")}</select></label>
      <label>Próximo contato<input id="crm-proximo" type="date"></label>
      <label class="form-wide">Observação<input id="crm-obs"></label>
      <button class="btn btn-gold" type="submit">Registrar contato</button>
    </form>
    <div class="list" style="margin-top:10px">${contatos.map((c) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(c.cliente)}
          <span class="badge">${esc(c.tipo)}</span></span></div>
        <div class="row-sub">${dataBR(c.data)}${c.observacao ? " · " + esc(c.observacao) : ""}
          ${c.proximoContato ? "· próximo " + dataBR(c.proximoContato) : ""}</div>
      </article>`).join("")}</div></section>
    <div class="toolbar" data-aba="lista"><label>Buscar cliente
      <input id="c-busca" type="search" placeholder="Nome…"></label></div>
    <div class="totals" id="c-totais" data-aba="lista"></div>
    <div class="list" id="c-lista" data-aba="lista"></div>`;
  const render = () => {
    const busca = $("#c-busca").value.toLowerCase();
    const lista = dados.clientes
      .filter((c) => !busca || (c.nome + " " + (c.variacoesNome || "")).toLowerCase().includes(busca))
      .sort((a, b) => (b.totalComprado || 0) - (a.totalComprado || 0));
    $("#c-totais").innerHTML = `<span><strong>${lista.length}</strong> cliente(s)</span>`;
    $("#c-lista").innerHTML = lista.slice(0, 300).map((c) => `
      <details class="row-card">
        <summary class="row-main"><span class="row-title">${esc(c.nome)}
          ${c.saldoAberto > 0.005 ? `<span class="badge warn">saldo ${brl(c.saldoAberto)}</span>` : ""}</span>
        <span class="row-value">${brl(c.totalComprado)}</span></summary>
        <div class="row-sub">${(() => {
          const l = lembreteRecompra(dados.vendas, c, hojeISO());
          if (!l) return `${c.quantidadeVendas || 0} compra(s)`;
          return `${l.compras} compra(s) · última compra há ${l.diasDesdeUltimaCompra} dia(s) (${dataBR(l.ultimaCompra)})` +
            (l.mediaDias === null
              ? `<br>Sem recompra ainda · ${l.diasDesdeUltimaCompra} dia(s) e contando`
              : `<br>Média de recompra: ${l.mediaDias} dia(s) (do cliente) · ${textoDiasRecompra(l)} (${dataBR(l.proximaRecompra)})`) +
            (c.vendasPendentes ? ` · ${c.vendasPendentes} pendente(s)` : "") +
            (l.top3.length ? `<br>Top 3: ${l.top3.map((t, i) =>
              `${i + 1}. ${esc(t.produto)} (${t.quantidade}x)`).join(" · ")}` : "");
        })()}
        </div>
      </details>`).join("") || semDados("Nenhum cliente encontrado.");
  };
  $("#c-busca").addEventListener("input", render);
  render();
  const formCRM = $("#form-crm");
  if (formCRM) formCRM.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const nome = $("#crm-cliente").value.trim();
    const cliente = dados.clientes.find((c) =>
      c.nome.toLowerCase() === nome.toLowerCase());
    await executarFluxo(registrarContatoCRM, {
      id: idOperacional("CRM"), cliente: nome,
      clienteId: cliente ? cliente.id : "", data: $("#crm-data").value,
      tipo: $("#crm-tipo").value, observacao: $("#crm-obs").value,
      proximoContato: $("#crm-proximo").value,
    }, "Contato registrado.");
  });
  aplicarAbas(view, [["lista", "Clientes"], ["recompra", "Recompra"],
    ["posvenda", "Pós-venda"]]);
}

/* ---------------- Compras (histórico) ---------------- */

function telaCompras(view) {
  const lista = [...dados.compras].sort((a, b) => (b.data || "").localeCompare(a.data || ""));
  const total = lista.reduce((s, c) => s + (c.totalRegistrado ?? c.totalAPagar ?? 0), 0);
  const formCompra = pode("compras") ? `
    <section class="section" style="margin-top:0" data-aba="nova"><h2>Nova compra (recebimento total)</h2>
    <form id="form-compra" class="card form-grid">
      <label>Fornecedor<input id="nc-fornecedor" required></label>
      ${campoData("nc-data", "Data")}
      <label>Pagamento<select id="nc-pagamento">
        <option value="pix">Pix</option><option value="dinheiro">Dinheiro</option>
        <option value="cartao">Cartão de crédito</option></select></label>
      <label>Vencimento do cartão<input id="nc-vencimento" type="date"></label>
      <label>Frete (R$)<input id="nc-frete" type="number" min="0" step="0.01" value="0"></label>
      <label>Desconto (R$)<input id="nc-desconto" type="number" min="0" step="0.01" value="0"></label>
      <label class="form-wide">Itens — uma linha por item:
        nome;etapa(producao/envase);unidade;quantidade;valorTotal
        <textarea id="nc-itens" rows="5" required
          placeholder="Essência X;producao;ml;100;120,00&#10;Frasco 50ml;envase;un;50;75,00"></textarea></label>
      <p class="form-wide kpi-note">O frete entra rateado no custo do insumo.
        O desconto não reduz o custo: vira lançamento financeiro rastreável.
        Dinheiro/Pix são pagos no ato; cartão gera conta a pagar.</p>
      <button class="btn btn-gold" type="submit">Receber compra e abastecer insumos</button>
    </form></section>` : "";
  view.innerHTML = formCompra + `
    <div class="alert-box" data-aba="historico">Compras importadas são <strong>somente registro histórico</strong>:
      não abasteceram o estoque de insumos. Compras novas pelo formulário acima
      abastecem os insumos no recebimento total.</div>
    <div class="totals" style="margin-top:14px" data-aba="historico">
      <span><strong>${lista.length}</strong> compra(s)</span>
      <span>Total registrado <strong>${brl(total)}</strong></span></div>
    <div class="list" data-aba="historico">${lista.map((c) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(c.fornecedorRegistrado || c.fornecedor || "Fornecedor não anotado")}
          ${c.operacional ? '<span class="badge ok">abasteceu insumos</span>'
            : '<span class="badge">histórico</span>'}</span>
        <span class="row-value">${brl(c.totalRegistrado ?? c.totalAPagar)}</span></div>
        <div class="row-sub">${dataBR(c.data)} · ${c.quantidadeItens || 0} item(ns)
          ${c.pagamentoRegistrado || c.pagamento ? "· " + esc(c.pagamentoRegistrado || c.pagamento) : ""}
          ${c.vencimento ? "· vence " + dataBR(c.vencimento) : ""}
          ${c.desconto ? "· desconto " + brl(c.desconto) : ""}
          ${c.frete ? "· frete " + brl(c.frete) : ""}</div>
      </article>`).join("") || semDados("Nenhuma compra registrada.")}</div>`;
  const form = $("#form-compra");
  if (form) form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    await executarFluxo(registrarCompraOperacional, {
      id: idOperacional("COMP-OP"), fornecedor: $("#nc-fornecedor").value,
      data: $("#nc-data").value, pagamento: $("#nc-pagamento").value,
      vencimento: $("#nc-vencimento").value,
      frete: Number($("#nc-frete").value || 0),
      desconto: Number($("#nc-desconto").value || 0),
      itens: $("#nc-itens").value,
    }, "Compra recebida e insumos abastecidos.");
  });
  aplicarAbas(view, [["historico", "Compras"], ["nova", "+ Nova compra"]]);
}

/* ---------------- Estoque / Financeiro / Mais ---------------- */

function telaEstoque(view) {
  const lista = [...dados.estoqueAcabado].sort((a, b) =>
    (a.tipo + a.produto + a.frasco).localeCompare(b.tipo + b.produto + b.frasco));
  const unidades = lista.reduce((s, i) => s + (i.quantidade || 0), 0);
  const custo = lista.reduce((s, i) => s + (i.valorCustoTotal || 0), 0);
  const insumos = [...dados.insumos].sort((a, b) =>
    (a.etapa + a.nome).localeCompare(b.etapa + b.nome));
  const valorInsumos = insumos.reduce((s, i) => s + (i.valorEstoque || 0), 0);
  const lotes = [...dados.lotesAmbar].sort((a, b) =>
    (b.dataProducao || "").localeCompare(a.dataProducao || ""));
  const lotesComSaldo = lotes.filter((l) => (l.volumeDisponivel || 0) > 0);
  const movimentacoes = [...dados.movimentacoes]
    .sort((a, b) => (b.data || "").localeCompare(a.data || "")).slice(0, 50);

  const datalistPerfumes = `<datalist id="perfumes-sp">${PERFUMES_SP.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>`;
  const formProducao = pode("estoque") ? datalistPerfumes + `
    <section class="section" data-aba="producao"><h2>Produção → lote âmbar</h2>
    <form id="form-producao" class="card form-grid">
      <label>Produto (registrado ou novo)<input id="np-produto" list="perfumes-sp" placeholder="Escolha ou digite um novo" required></label>
      <label>Tipo<select id="np-tipo">${TIPOS_PRODUTO.map((t) =>
        `<option value="${t}">${t}</option>`).join("")}</select></label>
      ${campoData("np-data", "Data da produção")}
      <label>Volume do lote (L)<input id="np-volume" type="number" min="0" step="0.001" required></label>
      <label>Dias de maceração (vazio = padrão do tipo)
        <input id="np-maceracao" type="number" min="0" step="1" placeholder="perfume 15 · demais 0"></label>
      <label class="form-wide">Insumos de produção — uma linha por insumo: nome;quantidade
        <textarea id="np-insumos" rows="4" required
          placeholder="Essência X;50&#10;Base Perfume;450"></textarea></label>
      <button class="btn btn-gold" type="submit">Produzir (baixa os insumos)</button>
    </form></section>
    <section class="section" data-aba="envase"><h2>Envasamento → estoque acabado</h2>
    <form id="form-envase" class="card form-grid">
      <label>Lote âmbar<select id="ne-lote" required>
        <option value="">Selecione…</option>
        ${lotesComSaldo.map((l) => `<option value="${esc(l.id)}">
          ${esc(l.produto)} · ${esc(l.tipo)} · ${l.volumeDisponivel} ${esc(l.unidadeVolume || "L")}
          · libera ${dataBR(l.dataLiberacao)}</option>`).join("")}
      </select></label>
      ${campoData("ne-data", "Data do envase")}
      <label>Volume usado (L)<input id="ne-volume" type="number" min="0" step="0.001" required></label>
      <label>Unidades produzidas<input id="ne-unidades" type="number" min="1" step="1" required></label>
      <label>Frasco<input id="ne-frasco" placeholder="50ml" required></label>
      <label>Preço de venda (R$)<input id="ne-preco" type="number" min="0" step="0.01" required></label>
      <label class="form-wide">Insumos de envase — uma linha por insumo: nome;quantidade
        <textarea id="ne-insumos" rows="4" required
          placeholder="Frasco 50ml;10&#10;Válvula;10"></textarea></label>
      <button class="btn btn-gold" type="submit">Envasar (custo real do lote)</button>
    </form></section>    <section class="section" data-aba="manual"><h2>Lançar no estoque acabado (sem produção)</h2>
    <form id="form-manual-acabado" class="card form-grid">
      <label>Produto (registrado ou novo)<input id="nm-produto" list="perfumes-sp" placeholder="Escolha ou digite um novo" required></label>
      <label>Tipo<select id="nm-tipo">${TIPOS_PRODUTO.map((t) =>
        `<option value="${t}">${t}</option>`).join("")}</select></label>
      <label>Frasco<input id="nm-frasco" placeholder="50ml" required></label>
      <label>Quantidade<input id="nm-quantidade" type="number" min="1" step="1" required></label>
      <label>Custo unitário (R$)<input id="nm-custo" type="number" min="0" step="0.01" required></label>
      <label>Preço de venda (R$)<input id="nm-preco" type="number" min="0" step="0.01" required></label>
      ${campoData("nm-data", "Data do lançamento")}
      <label>Observações<input id="nm-obs"></label>
      <button class="btn btn-gold" type="submit">Lançar no estoque acabado</button>
    </form></section>
` : "";

  view.innerHTML = `
    <div class="totals">
      <span>Acabado: <strong>${lista.length}</strong> linha(s) ·
        <strong>${unidades}</strong> unidade(s) · custo <strong>${brl(custo)}</strong></span>
      <span>Insumos: <strong>${insumos.length}</strong> item(ns) ·
        <strong>${brl(valorInsumos)}</strong></span>
      <span>Âmbar: <strong>${lotesComSaldo.length}</strong> lote(s) com saldo</span></div>
    <div class="toolbar" data-aba="acabado"><label>Buscar produto acabado
      <input id="e-busca" type="search" placeholder="Nome, tipo ou frasco…"></label></div>
    <div class="list" id="e-lista" data-aba="acabado"></div>
    ${formProducao}
    <section class="section" data-aba="insumos"><h2>Insumos</h2>
      <div class="list">${insumos.map((i) => `
        <article class="row-card">
          <div class="row-main"><span class="row-title">${esc(i.nome)}
            <span class="badge">${esc(i.etapa)}</span></span>
          <span class="row-value">${i.quantidade} ${esc(i.unidade)}</span></div>
          <div class="row-sub">custo unitário ${brl(i.custoUnitario)} ·
            valor em estoque ${brl(i.valorEstoque)}</div>
        </article>`).join("") || semDados("Nenhum insumo abastecido ainda. Registre uma compra operacional.")}</div>
    </section>
    <section class="section" data-aba="ambar"><h2>Estoque âmbar</h2>
      <div class="list">${lotes.filter((l) => !filtroTipoEstoque || String(l.tipo || "").toLowerCase() === filtroTipoEstoque).map((l) => `
        <article class="row-card">
          <div class="row-main"><span class="row-title">${esc(l.produto)}
            <span class="badge">${esc(l.tipo)}</span>
            <span class="badge ${l.status === "liberado" ? "ok" : "warn"}">${esc(l.status)}</span></span>
          <span class="row-value">${l.volumeDisponivel} ${esc(l.unidadeVolume || "L")}</span></div>
          <div class="row-sub">produzido ${dataBR(l.dataProducao)} · liberação ${dataBR(l.dataLiberacao)}
            · custo do lote ${brl(l.custoTotal)}</div>
        </article>`).join("") || semDados("Nenhum lote âmbar ainda.")}</div>
    </section>
    <section class="section" data-aba="movimentacoes"><h2>Movimentações recentes</h2>
      <div class="list">${movimentacoes.map((m) => `
        <article class="row-card">
          <div class="row-main"><span class="row-title">${esc(m.tipo)}</span>
          <span class="row-value">${m.quantidade} ${esc(m.unidade || "")}</span></div>
          <div class="row-sub">${dataBR(m.data)} · ${esc(m.produto || m.insumo || "")}
            ${m.origemTipo ? "· " + esc(m.origemTipo) + " " + esc(m.origemId || "") : ""}
            ${typeof m.custo === "number" ? "· custo " + brl(m.custo) : ""}</div>
        </article>`).join("") || semDados("Nenhuma movimentação registrada.")}</div>
    </section>`;

  const render = () => {
    const busca = $("#e-busca").value.toLowerCase();
    const filtrada = lista.filter((i) =>
      (!filtroTipoEstoque || String(i.tipo || "").toLowerCase() === filtroTipoEstoque) &&
      (!busca || (i.tipo + " " + i.produto + " " + i.frasco).toLowerCase().includes(busca)));
    $("#e-lista").innerHTML = filtrada.slice(0, 300).map((i) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(i.produto)}
          ${i.quantidade < 5 ? '<span class="badge warn">abaixo de 5</span>' : ""}</span>
        <span class="row-value">${i.quantidade || 0} un</span></div>
        <div class="row-sub">${esc(i.tipo)} · ${esc(i.frasco)} · custo ${brl(i.custoUnitario)}
          · venda ${brl(i.precoVenda)} · ${esc(i.status)}
          ${i.loteAmbarId ? "· lote " + esc(i.loteAmbarId) : ""}</div>
      </article>`).join("") || semDados("Nenhum item de estoque acabado.");
  };
  $("#e-busca").addEventListener("input", render);
  render();

  const formProducaoEl = $("#form-producao");
  if (formProducaoEl) formProducaoEl.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    await executarFluxo(registrarProducao, {
      id: idOperacional("AMB"), produto: $("#np-produto").value,
      tipo: $("#np-tipo").value, data: $("#np-data").value,
      volume: Number($("#np-volume").value),
      diasMaceracao: $("#np-maceracao").value,
      insumos: $("#np-insumos").value,
    }, "Lote âmbar produzido.");
  });
  const formEnvase = $("#form-envase");
  if (formEnvase) formEnvase.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const entrada = {
      id: idOperacional("ENV"), estoqueAcabadoId: idOperacional("ACAB"),
      loteAmbarId: $("#ne-lote").value, data: $("#ne-data").value,
      volumeUsado: Number($("#ne-volume").value),
      unidades: Number($("#ne-unidades").value),
      frasco: $("#ne-frasco").value, precoVenda: Number($("#ne-preco").value),
      insumos: $("#ne-insumos").value,
    };
    // Antes da liberação: avisa e pede confirmação, sem travar.
    const lote = dados.lotesAmbar.find((l) => l.id === entrada.loteAmbarId);
    if (lote && entrada.data < lote.dataLiberacao) {
      const ok = confirm("Este lote está em maceração até " +
        dataBR(lote.dataLiberacao) + ". Envasar antes da liberação mesmo assim?");
      if (!ok) return;
      entrada.confirmouAntesLiberacao = true;
    }
    await executarFluxo(registrarEnvasamento, entrada,
      "Envasamento concluído e estoque acabado atualizado.");
  });  const formManual = $("#form-manual-acabado");
  if (formManual) formManual.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    await executarFluxo(registrarEntradaManualAcabado, {
      id: idOperacional("ACAB"), produto: $("#nm-produto").value,
      tipo: $("#nm-tipo").value, frasco: $("#nm-frasco").value,
      quantidade: Number($("#nm-quantidade").value),
      custoUnitario: Number($("#nm-custo").value),
      precoVenda: Number($("#nm-preco").value),
      data: $("#nm-data").value, observacoes: $("#nm-obs").value,
    }, "Produto lançado no estoque acabado.");
  });
  if (filtroTipoEstoque) {
    if ($("#np-tipo")) $("#np-tipo").value = filtroTipoEstoque;
    if ($("#nm-tipo")) $("#nm-tipo").value = filtroTipoEstoque;
  }
  aplicarAbas(view, [["acabado", "Acabado"], ["producao", "Produção"],
    ["envase", "Envase"], ["manual", "+ Manual"], ["insumos", "Insumos"],
    ["ambar", "Âmbar"], ["movimentacoes", "Movimentações"]]);
}

const ROTULOS_FINANCEIRO = {
  pagamento_compra: "Pagamento de compra", conta_pagar: "Conta a pagar",
  desconto_obtido: "Desconto obtido", recebimento_venda: "Recebimento de venda",
  conta_receber: "Conta a receber", estorno_recebimento: "Estorno de recebimento",
  estorno_conta_receber: "Estorno de conta a receber",
  despesa: "Despesa", perda: "Perda",
  conta_receber_revendedor: "Conta a receber (revendedor)",
  recebimento_revendedor: "Recebimento (revendedor)",
};

function telaFinanceiro(view) {
  const k = computeKPIs(dados, anoSelecionado);
  const abertas = dados.vendas.filter((v) => (v.saldo || 0) > 0.005 &&
      v.status !== "cancelada")
    .sort((a, b) => (a.data || "").localeCompare(b.data || ""));
  const lancamentos = [...dados.financeiro]
    .sort((a, b) => (b.data || "").localeCompare(a.data || ""));
  const aPagar = lancamentos.filter((f) => f.tipo === "conta_pagar" && f.status === "aberta")
    .reduce((soma, f) => soma + (f.valor || 0), 0);
  const aReceberFluxo = lancamentos.filter((f) => f.tipo === "conta_receber" && f.status === "aberta")
    .reduce((soma, f) => soma + (f.valor || 0), 0);
  const formDespesa = pode("financeiro") ? `
    <section class="section" style="margin-top:0" data-aba="despesa"><h2>Despesa ou perda</h2>
    <form id="form-despesa" class="card form-grid">
      <label>Tipo<select id="fd-tipo">
        <option value="despesa">Despesa</option>
        <option value="perda">Perda</option></select></label>
      <label>Categoria<select id="fd-categoria"></select></label>
      ${campoData("fd-data", "Data")}
      <label>Valor (R$)<input id="fd-valor" type="number" min="0" step="0.01"></label>
      <label>Descrição<input id="fd-descricao" required></label>
      <label>Situação (despesa)<select id="fd-status">
        <option value="pago">Pago</option>
        <option value="a_pagar">A pagar</option></select></label>
      <label>Vencimento (a pagar)<input id="fd-vencimento" type="date"></label>
      <label>Produto acabado (perda, opcional)<select id="fd-item">
        <option value="">Nenhum</option>
        ${dados.estoqueAcabado.filter((i) => (i.quantidade || 0) > 0).map((i) =>
          `<option value="${esc(i.id)}">${esc(i.produto)} · ${esc(i.frasco)} · ${i.quantidade} un</option>`).join("")}
      </select></label>
      <label>Quantidade da perda<input id="fd-qtd" type="number" min="1" step="1"></label>
      <p class="form-wide kpi-note">Despesa e perda entram no lucro líquido.
        Perda de produto baixa o estoque; sem valor, usa o custo.</p>
      <button class="btn btn-gold" type="submit">Lançar</button>
    </form></section>` : "";
  view.innerHTML = formDespesa + `
    <div class="kpi-grid" data-aba="resumo">
      ${kpiCard("Recebido " + k.ano, brl(k.recebido), "entrada de caixa registrada")}
      ${kpiCard("A receber (clientes)", brl(k.aReceberClientes),
        { texto: k.vendasAbertas + " venda(s) com saldo", alerta: k.vendasAbertas > 0 })}
      ${kpiCard("Compras registradas " + k.ano, brl(k.totalCompras), "somente histórico")}
      ${kpiCard("Descontos obtidos " + k.ano, brl(k.descontosCompras), "rastreáveis por compra")}
      ${kpiCard("Contas a pagar (cartão)", brl(aPagar), "compras operacionais em aberto")}
      ${kpiCard("Contas a receber (prazo)", brl(aReceberFluxo), "cobrança preparada para enviar")}
      ${k.lucroBruto === null
        ? kpiCard("Lucro bruto / líquido", null, "sem vendas no ano", true)
        : kpiCard("Lucro bruto / líquido", brl(k.lucroBruto) + " / " + brl(k.lucroLiquido),
            "despesas " + brl(k.despesasAno) + " · perdas " + brl(k.perdasAno) +
            (k.vendasCustoEstimado ? " · " + k.vendasCustoEstimado + " venda(s) com custo do Base44" : ""))}
    </div>
    <section class="section" data-aba="lancamentos"><h2>Lançamentos do fluxo</h2>
      <div class="list">${lancamentos.slice(0, 100).map((f) => `
        <article class="row-card">
          <div class="row-main"><span class="row-title">${esc(ROTULOS_FINANCEIRO[f.tipo] || f.tipo)}
            <span class="badge ${f.status === "aberta" ? "warn" : "ok"}">${esc(f.status || "")}</span></span>
          <span class="row-value">${brl(f.valor)}</span></div>
          <div class="row-sub">${dataBR(f.data)}
            ${f.vencimento && f.vencimento !== f.data ? "· vence " + dataBR(f.vencimento) : ""}
            ${f.fornecedor ? "· " + esc(f.fornecedor) : ""}
            ${f.cliente ? "· " + esc(f.cliente) : ""}
            ${f.formaPagamento ? "· " + esc(f.formaPagamento) : ""}
            ${f.compraId ? "· compra " + esc(f.compraId) : ""}
            ${f.vendaId ? "· venda " + esc(f.vendaId) : ""}
            ${f.categoria ? "· " + esc(f.categoria) : ""}
            ${f.descricao && ["despesa", "perda"].includes(f.tipo) ? "· " + esc(f.descricao) : ""}</div>
          ${f.cobrancaPreparada && f.status === "aberta" && f.textoCobranca
            ? `<div class="row-sub" style="margin-top:6px">Cobrança preparada: ${esc(f.textoCobranca)}</div>` : ""}
        </article>`).join("") || semDados("Nenhum lançamento do fluxo ainda.")}</div>
    </section>
    <section class="section" data-aba="receber"><h2>Vendas com saldo aberto</h2>
      <div class="list">${abertas.map((v) => `
        <article class="row-card">
          <div class="row-main"><span class="row-title">${esc(v.cliente)}${badgePagamento(v)}</span>
          <span class="row-value">${brl(v.saldo)}</span></div>
          <div class="row-sub">${dataBR(v.data)} · ${esc(v.essenciaProduto)} · ${esc(v.tamanho)}
            · total ${brl(v.precoVenda)} · recebido ${brl(v.entradaCaixa)}</div>
        </article>`).join("") || semDados("Nenhum saldo aberto.")}</div>
    </section>`;
  const formD = $("#form-despesa");
  if (formD) {
    const atualizarCategorias = () => {
      const cats = $("#fd-tipo").value === "perda" ? CATEGORIAS_PERDA : CATEGORIAS_DESPESA;
      $("#fd-categoria").innerHTML = cats.map((c) => `<option>${esc(c)}</option>`).join("");
    };
    $("#fd-tipo").addEventListener("change", atualizarCategorias);
    if (tipoDespesaInicial) $("#fd-tipo").value = tipoDespesaInicial;
    atualizarCategorias();
    formD.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      await executarFluxo(registrarDespesaPerda, {
        tipo: $("#fd-tipo").value, categoria: $("#fd-categoria").value,
        data: $("#fd-data").value, valor: $("#fd-valor").value,
        descricao: $("#fd-descricao").value, status: $("#fd-status").value,
        vencimento: $("#fd-vencimento").value,
        estoqueAcabadoId: $("#fd-item").value,
        quantidade: $("#fd-qtd").value,
      }, "Lançamento registrado.");
    });
  }
  aplicarAbas(view, [["resumo", "Resumo"], ["receber", "A receber"],
    ["lancamentos", "Lançamentos"], ["despesa", "+ Despesa/perda"]]);
}

/* ---------------- Revendedores ---------------- */

function telaRevendedores(view) {
  const comSaldo = dados.estoqueAcabado.filter((i) => (i.quantidade || 0) > 0);
  const opcoesRev = dados.revendedores.filter((r) => r.ativo !== false)
    .map((r) => `<option value="${esc(r.id)}">${esc(r.nome)}</option>`).join("");
  const opcoesItem = comSaldo.map((i) =>
    `<option value="${esc(i.id)}" data-preco="${i.precoVenda || 0}" data-produto="${esc(i.produto)}">${esc(i.produto)} · ${esc(i.frasco)} · ${i.quantidade} un</option>`).join("");
  const rotuloModalidade = { consignado: "Consignado", cartao: "Cartão", prazo: "Prazo" };
  const cardRevendedor = (r) => {
    const lotes = lotesRevendedor(r).filter((l) => l.quantidade > 0)
      .sort((a, b) => String(a.dataEntrada || "").localeCompare(String(b.dataEntrada || "")));
    const resumo = resumoRevendedor(r, dados.vendas);
    const historico = dados.transferencias.filter((t) => t.revendedorId === r.id)
      .sort((a, b) => (b.data || "").localeCompare(a.data || ""));
    const linhaLote = (l) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(l.produto)} · ${esc(l.frasco)}
          <span class="badge">${esc(rotuloModalidade[l.modalidade] || l.modalidade || "Consignado")}</span></span>
        <span class="row-value">${l.quantidade} un</span></div>
        <div class="row-sub">Entrada ${dataBR(l.dataEntrada)} · inicial ${l.quantidadeInicial || l.quantidade} un
          · custo ${brl(l.custoUnitario || 0)} · preço revendedor ${brl(l.precoTransferencia || 0)}
          · lucro/un ${brl((l.precoTransferencia || 0) - (l.custoUnitario || 0))}</div>
        <div class="form-grid" style="margin-top:8px">
          <label>Qtd<input type="number" min="1" max="${l.quantidade}" step="1" value="1"
            data-baixa-qtd="${esc(l.id)}"></label>
          <label>Data<input type="date" value="${hojeISO()}" data-baixa-data="${esc(l.id)}"></label>
          <label>Forma (vendeu)<select data-baixa-forma="${esc(l.id)}">
            <option value="pix">Pix</option><option value="dinheiro">Dinheiro</option>
            <option value="prazo">Prazo</option><option value="cartao">Cartão</option></select></label>
          <label>Vencimento (prazo/cartão)<input type="date" data-baixa-venc="${esc(l.id)}"></label>
          <label>Motivo (opcional)<input data-baixa-motivo="${esc(l.id)}"></label>
          <button type="button" class="btn btn-gold" data-baixa="vendeu"
            data-rev="${esc(r.id)}" data-lote="${esc(l.id)}">Vendeu</button>
          ${(l.modalidade || "consignado") === "consignado" ? `<button type="button" class="btn btn-ghost"
            data-baixa="devolveu" data-rev="${esc(r.id)}" data-lote="${esc(l.id)}">Devolveu</button>` : ""}
        </div>
      </article>`;
    return `
    <details class="row-card">
      <summary>
        <span class="row-title">${esc(r.nome)}
          ${r.saldoDevedor > 0.005 ? `<span class="badge warn">saldo ${brl(r.saldoDevedor)}</span>` : ""}</span>
        <span class="row-value">${resumo.unidadesEmPoder} un · lucro ${brl(resumo.lucroRealizado)}</span>
        <div class="row-sub">${r.contato ? esc(r.contato) + " · " : ""}valor em poder ${brl(resumo.valorEmPoder)}
          · lucro potencial ${brl(resumo.lucroPotencialEmPoder)}
          ${r.limiteCredito ? "· limite " + brl(r.limiteCredito) : ""}</div>
      </summary>
      <div class="tabs" style="margin-top:10px">
        ${[["estoque", "Estoque"], ["amostras", "Amostras"], ["historico", "Histórico"], ["financeiro", "Financeiro"]]
          .map(([id, rotulo], i) => `<button type="button" data-rev-aba="${id}" data-rev="${esc(r.id)}"
            class="${i === 0 ? "active" : ""}">${rotulo}</button>`).join("")}
      </div>
      <div data-rev-painel="estoque" data-rev="${esc(r.id)}">
        <div class="list">${lotes.map(linhaLote).join("") ||
          semDados("Nenhum produto em poder deste revendedor.")}</div>
      </div>
      <div data-rev-painel="amostras" data-rev="${esc(r.id)}" hidden>
        <div class="tabs">
          <button type="button" data-amostra-filtro="tem" data-rev="${esc(r.id)}" class="active">Tem amostra</button>
          <button type="button" data-amostra-filtro="nao" data-rev="${esc(r.id)}">Não tem</button>
        </div>
        <label>Buscar perfume<input data-amostra-busca="${esc(r.id)}" placeholder="Digite para filtrar"></label>
        <div class="list" data-amostra-lista="${esc(r.id)}" style="margin-top:8px"></div>
      </div>
      <div data-rev-painel="historico" data-rev="${esc(r.id)}" hidden>
        <label>Filtrar<select data-hist-filtro="${esc(r.id)}">
          <option value="">Tudo</option><option value="entrada">Entradas</option>
          <option value="baixa">Baixas/vendas</option><option value="devolucao">Devoluções</option>
          <option value="amostra">Amostras</option></select></label>
        <div class="list" data-hist-lista="${esc(r.id)}" style="margin-top:8px"></div>
      </div>
      <div data-rev-painel="financeiro" data-rev="${esc(r.id)}" hidden>
        <div class="row-sub">Lucro total realizado <strong>${brl(resumo.lucroRealizado)}</strong>
          · lucro potencial em poder (consignado) <strong>${brl(resumo.lucroPotencialEmPoder)}</strong><br>
          Valor em poder ${brl(resumo.valorEmPoder)} · saldo devedor ${brl(resumo.saldoDevedor)}</div>
        <div class="list" style="margin-top:8px">${resumo.lucroPorProduto.map((p) => `
          <article class="row-card"><div class="row-main">
            <span class="row-title">${esc(p.produto)}</span>
            <span class="row-value">lucro ${brl(p.lucroRealizado)}</span></div>
            <div class="row-sub">${p.quantidade} un vendidas · total ${brl(p.total)}</div>
          </article>`).join("") || semDados("Nenhuma venda deste revendedor ainda.")}</div>
      </div>
    </details>`;
  };
  view.innerHTML = `
    ${regrasGestaoPendentes ? `<div class="alert-box">As regras novas do Firestore
      (revendedores/CRM) ainda precisam ser publicadas no Firebase Console
      para gravar nesta tela.</div>` : ""}
    <section class="section" style="margin-top:0" data-aba="lista"><h2>Revendedores</h2>
    <div class="list">${dados.revendedores.map(cardRevendedor).join("") ||
      semDados("Nenhum revendedor cadastrado.")}</div></section>
    <section class="section" data-aba="novo"><h2>Novo revendedor</h2>
    <form id="form-revendedor" class="card form-grid">
      <label>Nome<input id="rv-nome" required></label>
      <label>Contato<input id="rv-contato" placeholder="WhatsApp"></label>
      <label>Limite de crédito (R$, 0 = sem limite)
        <input id="rv-limite" type="number" min="0" step="0.01" value="0"></label>
      <button class="btn btn-gold" type="submit">Cadastrar revendedor</button>
    </form></section>
    <section class="section" data-aba="transferir"><h2>Transferir para revendedor</h2>
    <form id="form-transferencia" class="card form-grid">
      <label>Revendedor<select id="tr-rev" required><option value="">Selecione…</option>${opcoesRev}</select></label>
      <label>Buscar produto<input id="tr-busca" placeholder="Digite para filtrar"></label>
      <label>Produto (estoque com saldo)<select id="tr-item" required><option value="">Selecione…</option>${opcoesItem}</select></label>
      ${campoData("tr-data", "Data")}
      <label>Quantidade<input id="tr-qtd" type="number" min="1" step="1" value="1" required></label>
      <label>Preço revendedor unitário (R$)<input id="tr-preco" type="number" min="0" step="0.01" required></label>
      <label>Modalidade<select id="tr-modalidade">
        <option value="consignado">Consignado</option>
        <option value="cartao">Cartão de crédito</option>
        <option value="prazo">Prazo</option></select></label>
      <label>Vencimento (cartão/prazo)<input id="tr-vencimento" type="date"></label>
      <label>Motivo (opcional)<input id="tr-motivo"></label>
      <p class="form-wide kpi-note">Consignado: débito só no acerto, pode devolver.
        Cartão/prazo: já gera venda e conta a receber do revendedor.</p>
      <button class="btn btn-gold" type="submit">Transferir (baixa o estoque)</button>
    </form></section>
    <section class="section" data-aba="historico"><h2>Histórico geral</h2>
    <div class="list">${[...dados.transferencias]
      .sort((a, b) => (b.data || "").localeCompare(a.data || "")).slice(0, 50)
      .map((t) => `<article class="row-card">
        <div class="row-main"><span class="row-title">${esc(t.revendedor)}
          <span class="badge">${esc(t.modalidade)}</span></span>
        <span class="row-value">${t.total ? brl(t.total) : t.quantidade + " un"}</span></div>
        <div class="row-sub">${dataBR(t.data)} · ${esc(t.produto)} · ${esc(t.frasco)} · ${t.quantidade} un
          ${t.vencimento ? "· vence " + dataBR(t.vencimento) : ""}
          ${t.motivo ? "· " + esc(t.motivo) : ""}</div>
      </article>`).join("") || semDados("Nenhuma movimentação ainda.")}</div></section>`;
  // Amostras: por padrão só as que tem; as que não tem ficam ocultas.
  const estadoAmostra = {};
  const renderAmostras = (revId) => {
    const rev = dados.revendedores.find((r) => r.id === revId);
    const lista = view.querySelector(`[data-amostra-lista="${CSS.escape(revId)}"]`);
    if (!rev || !lista) return;
    const filtro = estadoAmostra[revId] || "tem";
    const busca = (view.querySelector(`[data-amostra-busca="${CSS.escape(revId)}"]`)?.value || "")
      .toLowerCase();
    const tem = new Map((rev.amostras || []).map((a) => [a.produto.toLowerCase(), a]));
    const nomes = PERFUMES_SP.filter((n) =>
      (filtro === "tem") === tem.has(n.toLowerCase()) &&
      n.toLowerCase().includes(busca));
    lista.innerHTML = nomes.map((n) => {
      const amostra = tem.get(n.toLowerCase());
      return `<article class="row-card"><div class="row-main">
        <span class="row-title">${esc(n)}</span>
        ${amostra
          ? `<span class="row-value">desde ${dataBR(amostra.dataEntrega)}</span>`
          : `<button type="button" class="btn btn-ghost" data-amostra-entregar="${esc(n)}"
              data-rev="${esc(revId)}">Entregar amostra</button>`}
        </div>${amostra ? `<div class="row-sub"><button type="button" class="btn btn-ghost"
          data-amostra-desfazer="${esc(n)}" data-rev="${esc(revId)}">Desfazer</button></div>` : ""}
      </article>`;
    }).join("") || semDados(filtro === "tem"
      ? "Nenhuma amostra entregue ainda." : "Nenhum perfume sem amostra neste filtro.");
    lista.querySelectorAll("[data-amostra-entregar]").forEach((b) =>
      b.addEventListener("click", () => executarFluxo(registrarAmostraRevendedor, {
        id: idOperacional("AMO-REV"), revendedorId: revId,
        produto: b.dataset.amostraEntregar, data: hojeISO(),
      }, "Amostra registrada.")));
    lista.querySelectorAll("[data-amostra-desfazer]").forEach((b) =>
      b.addEventListener("click", () => executarFluxo(registrarAmostraRevendedor, {
        id: idOperacional("AMO-REV"), revendedorId: revId,
        produto: b.dataset.amostraDesfazer, data: hojeISO(), acao: "desfazer",
      }, "Amostra desfeita.")));
  };
  const renderHistorico = (revId) => {
    const lista = view.querySelector(`[data-hist-lista="${CSS.escape(revId)}"]`);
    if (!lista) return;
    const filtro = view.querySelector(`[data-hist-filtro="${CSS.escape(revId)}"]`)?.value || "";
    const tipoDe = (t) => t.modalidade === "devolucao" ? "devolucao"
      : t.modalidade === "acerto" ? "baixa"
      : String(t.modalidade || "").startsWith("amostra") ? "amostra" : "entrada";
    const rotulo = { entrada: "Entrada", baixa: "Baixa/venda",
      devolucao: "Devolução", amostra: "Amostra" };
    lista.innerHTML = dados.transferencias
      .filter((t) => t.revendedorId === revId && (!filtro || tipoDe(t) === filtro))
      .sort((a, b) => (b.data || "").localeCompare(a.data || ""))
      .map((t) => `<article class="row-card">
        <div class="row-main"><span class="row-title">${esc(t.produto)}
          <span class="badge">${rotulo[tipoDe(t)]}</span></span>
        <span class="row-value">${t.total ? brl(t.total) : t.quantidade + " un"}</span></div>
        <div class="row-sub">${dataBR(t.data)} · ${esc(t.frasco)} · ${t.quantidade} un
          ${t.motivo ? "· " + esc(t.motivo) : ""}</div>
      </article>`).join("") || semDados("Nada neste filtro.");
  };
  dados.revendedores.forEach((r) => { renderAmostras(r.id); renderHistorico(r.id); });
  view.querySelectorAll("[data-rev-aba]").forEach((b) =>
    b.addEventListener("click", () => {
      view.querySelectorAll(`[data-rev-aba][data-rev="${CSS.escape(b.dataset.rev)}"]`)
        .forEach((x) => x.classList.toggle("active", x === b));
      view.querySelectorAll(`[data-rev-painel][data-rev="${CSS.escape(b.dataset.rev)}"]`)
        .forEach((p) => { p.hidden = p.dataset.revPainel !== b.dataset.revAba; });
    }));
  view.querySelectorAll("[data-amostra-filtro]").forEach((b) =>
    b.addEventListener("click", () => {
      estadoAmostra[b.dataset.rev] = b.dataset.amostraFiltro;
      view.querySelectorAll(`[data-amostra-filtro][data-rev="${CSS.escape(b.dataset.rev)}"]`)
        .forEach((x) => x.classList.toggle("active", x === b));
      renderAmostras(b.dataset.rev);
    }));
  view.querySelectorAll("[data-amostra-busca]").forEach((input) =>
    input.addEventListener("input", () => renderAmostras(input.dataset.amostraBusca)));
  view.querySelectorAll("[data-hist-filtro]").forEach((sel) =>
    sel.addEventListener("change", () => renderHistorico(sel.dataset.histFiltro)));
  view.querySelectorAll("[data-baixa]").forEach((b) =>
    b.addEventListener("click", async () => {
      const loteId = b.dataset.lote;
      const campo = (attr) => view.querySelector(`[data-baixa-${attr}="${CSS.escape(loteId)}"]`);
      const base = { revendedorId: b.dataset.rev, loteId,
        data: campo("data").value, quantidade: Number(campo("qtd").value),
        motivo: campo("motivo").value };
      if (b.dataset.baixa === "devolveu") {
        await executarFluxo(devolverDeRevendedor,
          { ...base, id: idOperacional("DEV-REV") }, "Devolução registrada.");
      } else {
        await executarFluxo(acertarRevendedor, { ...base,
          id: idOperacional("ACE-REV"), formaPagamento: campo("forma").value,
          vencimento: campo("venc").value }, "Baixa registrada.");
      }
    }));
  $("#form-revendedor").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    await executarFluxo(cadastrarRevendedor, {
      id: idOperacional("REV"), nome: $("#rv-nome").value,
      contato: $("#rv-contato").value,
      limiteCredito: Number($("#rv-limite").value || 0), data: hojeISO(),
    }, "Revendedor cadastrado.");
  });
  $("#tr-busca").addEventListener("input", (ev) => {
    const termo = ev.target.value.toLowerCase();
    [...$("#tr-item").options].forEach((opt) => {
      opt.hidden = !!opt.value && !opt.textContent.toLowerCase().includes(termo);
    });
  });
  $("#tr-item").addEventListener("change", (ev) => {
    const opt = ev.target.selectedOptions[0];
    if (opt && opt.dataset.preco) $("#tr-preco").value = opt.dataset.preco;
  });
  $("#form-transferencia").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const rev = dados.revendedores.find((r) => r.id === $("#tr-rev").value);
    const opt = $("#tr-item").selectedOptions[0];
    const produto = opt?.dataset.produto || "";
    const temAmostra = rev && (rev.amostras || []).some(
      (a) => a.produto.toLowerCase() === produto.toLowerCase());
    if (rev && produto && !temAmostra &&
        !confirm(`${rev.nome} ainda não tem amostra de ${produto}. Transferir mesmo assim?`)) return;
    await executarFluxo(transferirParaRevendedor, {
      id: idOperacional("TRF-REV"), revendedorId: $("#tr-rev").value,
      estoqueAcabadoId: $("#tr-item").value, data: $("#tr-data").value,
      quantidade: Number($("#tr-qtd").value),
      precoUnitario: Number($("#tr-preco").value),
      modalidade: $("#tr-modalidade").value,
      vencimento: $("#tr-vencimento").value,
      motivo: $("#tr-motivo").value,
    }, "Transferência registrada.");
  });
  aplicarAbas(view, [["lista", "Revendedores"], ["novo", "+ Novo"],
    ["transferir", "Transferir"], ["historico", "Histórico"]]);
}

/* ---------------- Backup e exportação ---------------- */

const EXPORTACOES = [
  ["clientes", "Clientes"], ["vendas", "Vendas"], ["compras", "Compras"],
  ["estoqueAcabado", "Estoque acabado"], ["insumos", "Insumos"],
  ["lotesAmbar", "Lotes âmbar"], ["financeiro", "Financeiro"],
  ["movimentacoes", "Movimentações"], ["revendedores", "Revendedores"],
  ["transferencias", "Transferências revendedor"], ["crm", "CRM"],
];
function baixarArquivo(nome, conteudo, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = document.createElement("a");
  a.href = url; a.download = nome; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function telaExportar(view) {
  view.innerHTML = `
    <div class="alert-box">Exporta os dados já carregados neste aparelho.
      CSV abre no Excel; o relatório abre para imprimir/salvar em PDF.</div>
    <section class="section" data-aba="excel"><h2>Excel (CSV)</h2>
      <div class="menu-list">${EXPORTACOES.map(([id, rotulo]) =>
        `<button type="button" data-exportar="${id}">${rotulo}
          <span>${(dados[id] || []).length} registro(s)</span></button>`).join("")}
      </div></section>
    <section class="section" data-aba="backup"><h2>Backup completo</h2>
      <div class="card"><p>Arquivo JSON com todos os dados carregados.</p>
      <p><button class="btn btn-gold" id="btn-backup" type="button">Baixar backup JSON</button></p></div>
    </section>
    <section class="section" data-aba="relatorio"><h2>Relatório PDF</h2>
      <div class="card"><p>Resumo do ano selecionado (${anoSelecionado}) para imprimir ou salvar em PDF.</p>
      <p><button class="btn btn-gold" id="btn-relatorio" type="button">Abrir relatório</button></p></div>
    </section>`;
  view.querySelectorAll("[data-exportar]").forEach((b) =>
    b.addEventListener("click", () => {
      const id = b.dataset.exportar;
      baixarArquivo("stockflow-" + id + "-" + hojeISO() + ".csv",
        "\ufeff" + gerarCSV(dados[id] || []), "text/csv;charset=utf-8");
    }));
  $("#btn-backup").addEventListener("click", () => {
    const { ...todos } = dados;
    baixarArquivo("stockflow-backup-" + hojeISO() + ".json",
      backupJSON(todos), "application/json");
  });
  $("#btn-relatorio").addEventListener("click", () => {
    const k = computeKPIs(dados, anoSelecionado);
    const linha = (r, v) => `<tr><td>${esc(r)}</td><td style="text-align:right">${esc(v)}</td></tr>`;
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
      <title>SP Parfum StockFlow — ${k.ano}</title>
      <style>body{font-family:Arial,sans-serif;color:#17352b;padding:32px}
      h1{color:#06402B}table{width:100%;border-collapse:collapse}
      td{padding:8px;border-bottom:1px solid #eee3cf}</style></head><body>
      <h1>SP Parfum StockFlow — relatório ${k.ano}</h1>
      <p>Gerado em ${dataBR(hojeISO())}</p><table>
      ${linha("Faturamento", brl(k.faturamento))}
      ${linha("Recebido", brl(k.recebido))}
      ${linha("Vendas", k.numeroVendas)}
      ${linha("Ticket médio", k.ticketMedio ? brl(k.ticketMedio) : "—")}
      ${linha("A receber (clientes)", brl(k.aReceberClientes))}
      ${linha("A receber (revendedores)", brl(k.aReceberRevendedores || 0))}
      ${linha("Despesas", brl(k.despesasAno))}
      ${linha("Perdas", brl(k.perdasAno))}
      ${linha("Lucro bruto", k.lucroBruto === null ? "aguardando dados" : brl(k.lucroBruto))}
      ${linha("Lucro líquido", k.lucroLiquido === null ? "aguardando dados" : brl(k.lucroLiquido))}
      ${linha("Estoque acabado", dados.estoqueAcabado.reduce((s, i) => s + (i.quantidade || 0), 0) + " un")}
      ${linha("Valor em insumos", brl(k.valorInsumos))}
      </table><h2>Mais vendidos</h2><table>
      ${k.ranking.map((r) => linha(r.nome, r.quantidade + " · " + brl(r.valor))).join("")}
      </table><script>window.print()<\/script></body></html>`;
    const janela = window.open("", "_blank");
    if (!janela) { toast("Permita pop-ups para abrir o relatório."); return; }
    janela.document.write(html); janela.document.close();
  });
  aplicarAbas(view, [["excel", "Excel"], ["backup", "Backup"],
    ["relatorio", "Relatório PDF"]]);
}

function telaFornecedores(view) {
  const mapa = new Map();
  for (const c of dados.compras) {
    const nome = c.fornecedorRegistrado || c.fornecedor || "Fornecedor não anotado";
    const f = mapa.get(nome) || { nome, compras: 0, total: 0, ultima: "" };
    f.compras += 1;
    f.total += c.totalRegistrado ?? c.totalAPagar ?? 0;
    if ((c.data || "") > f.ultima) f.ultima = c.data;
    mapa.set(nome, f);
  }
  const lista = [...mapa.values()].sort((a, b) => b.total - a.total);
  view.innerHTML = `
    <div class="totals"><span><strong>${lista.length}</strong> fornecedor(es)</span></div>
    <div class="list">${lista.map((f) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(f.nome)}</span>
        <span class="row-value">${brl(f.total)}</span></div>
        <div class="row-sub">${f.compras} compra(s) registrada(s)
          ${f.ultima ? "· última em " + dataBR(f.ultima) : ""}</div>
      </article>`).join("") || semDados("Nenhum fornecedor ainda.")}</div>`;
}

function telaMais(view) {
  const itens = [
    ["exportar", "Backup e exportação", "CSV (Excel), backup JSON e relatório PDF"],
    ["importar", "Importar dados", "clientes, vendas, compras e estoque via CSV local"],
    ["permissoes", "Permissões", "acesso individual da equipe"],
  ].filter(([id]) => { const r = ROTAS.find((x) => x.id === id); return !r.permissao || pode(r.permissao); });
  view.innerHTML = `<div class="menu-list">
    ${itens.map(([id, rotulo, sub]) =>
      `<button type="button" data-ir="${id}">${rotulo}<span>${esc(sub)}</span></button>`).join("")}
    <button type="button" id="btn-signout">Sair<span>${esc(usuario ? usuario.email : "")}</span></button>
  </div>
  <section class="section"><h2>Senha para o app instalado</h2>
  <form id="form-senha" class="card form-grid">
    <p class="form-wide kpi-note">No app da tela inicial o login Google volta pra tela inicial.
      Defina uma senha aqui (logado no navegador) e entre no app com e-mail e senha.</p>
    <label>Nova senha<input id="nova-senha" type="password" minlength="6" required autocomplete="new-password"></label>
    <button class="btn btn-gold" type="submit">Definir senha</button>
  </form></section>`;
  view.querySelectorAll("[data-ir]").forEach((b) =>
    b.addEventListener("click", () => navegar(b.dataset.ir)));
  $("#btn-signout").addEventListener("click", () => { localStorage.removeItem("stockflow-login-em"); signOut(auth); });
  $("#form-senha").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const senha = $("#nova-senha").value;
    try {
      const temSenha = (usuario.providerData || []).some((p) => p.providerId === "password");
      if (temSenha) await updatePassword(usuario, senha);
      else await linkWithCredential(usuario, EmailAuthProvider.credential(usuario.email, senha));
      toast("Senha definida. Entre no app com e-mail e senha.");
      $("#nova-senha").value = "";
    } catch (e) {
      toast("Erro ao definir senha: " + (e.code || e.message));
    }
  });
}

/* ---------------- Importador local de CSVs ----------------
   Os arquivos ficam no aparelho de quem importa; nada é embutido no
   app. IDs determinísticos: reimportar atualiza, não duplica.
   Compras entram como histórico e NÃO abastecem insumos. */

const normalizarSim = (v) =>
  ["sim", "s", "true", "1"].includes(String(v || "").trim().toLowerCase());

const IMPORTACOES = [
  { id: "clientes", rotulo: "clientes.csv", colecao: COL.clientes,
    converter: (r) => r.cliente_id && ({
      _id: r.cliente_id, nome: r.nome, variacoesNome: r.variacoes_nome,
      quantidadeVendas: toNumber(r.quantidade_vendas) || 0,
      totalComprado: toNumber(r.total_comprado) || 0,
      totalRecebido: toNumber(r.total_recebido) || 0,
      saldoAberto: toNumber(r.saldo_aberto) || 0,
      vendasPendentes: toNumber(r.vendas_pendentes) || 0,
      primeiraCompra: r.primeira_compra, ultimaCompra: r.ultima_compra,
      origem: r.origem,
    }) },
  { id: "vendas", rotulo: "vendas.csv", colecao: COL.vendas,
    converter: (r) => (r.linha_planilha || r.venda_id_origem) && ({
      // Itens desmembrados da mesma linha (ex.: 10x20ml) têm item_origem
      // 1.2, 1.3…: entram no id para não sobrescreverem uns aos outros.
      _id: r.linha_planilha
        ? "VEN-" + r.linha_planilha + "-" + (r.venda_id_origem || "sem-id") +
          (r.item_origem && r.item_origem !== "1.1" ? "-" + r.item_origem : "")
        : "VEN-BASE44-" + r.venda_id_origem + "-" + (r.item_origem || "1.1"),
      vendaIdOrigem: r.venda_id_origem, clienteId: r.cliente_id, cliente: r.cliente,
      data: r.data, tipoProduto: r.tipo_produto, essenciaProduto: r.essencia_produto,
      tamanho: r.tamanho, precoVenda: toNumber(r.preco_venda) || 0,
      entradaCaixa: toNumber(r.entrada_caixa) || 0, saldo: toNumber(r.saldo) || 0,
      statusPagamento: r.status_pagamento, situacaoVenda: r.situacao_venda,
      canalVenda: r.canal_venda || "", tipoVenda: r.tipo_venda || "",
      formaPagamento: r.forma_pagamento || "", itemOrigem: r.item_origem || "",
      observacoes: r.observacoes, linhaPlanilha: toNumber(r.linha_planilha),
      origem: r.origem,
    }) },
  { id: "compras", rotulo: "compras.csv", colecao: COL.compras,
    converter: (r) => r.compra_id && ({
      _id: r.compra_id, data: r.data, fornecedorRegistrado: r.fornecedor_registrado,
      pagamentoRegistrado: r.pagamento_registrado,
      desconto: toNumber(r.desconto), frete: toNumber(r.frete),
      totalRegistrado: toNumber(r.total_registrado) || 0,
      quantidadeItens: toNumber(r.quantidade_itens) || 0,
      abasteceuEstoqueInsumos: false, somenteHistorico: true,
      observacoes: r.observacoes, origem: r.origem,
    }) },
  { id: "estoqueAcabado", rotulo: "estoque-acabado.csv", colecao: COL.estoqueAcabado,
    converter: (r) => r.produto && ({
      _id: slug(r.tipo) + "-" + slug(r.produto) + "-" + slug(r.frasco),
      tipo: r.tipo, produto: r.produto, frasco: r.frasco,
      quantidade: toNumber(r.quantidade) || 0,
      lotesBase44: toNumber(r.lotes_base44),
      loteOuDataExibido: r.lote_ou_data_exibido,
      custoUnitario: toNumber(r.custo_unitario) || 0,
      precoVenda: toNumber(r.preco_venda) || 0,
      margemPercentual: toNumber(r.margem_percentual),
      status: r.status, valorCustoTotal: toNumber(r.valor_custo_total) || 0,
      valorVendaTotal: toNumber(r.valor_venda_total) || 0, origem: r.origem,
    }) },
  { id: "comprasItens", rotulo: "compras-itens.csv", colecao: COL.comprasItens,
    converter: (r) => r.compra_id && ({
      _id: r.compra_id + "-" + r.linha_planilha + "-" + slug(r.categoria),
      compraId: r.compra_id, categoria: r.categoria, item: r.item,
      quantidadeRegistrada: r.quantidade_registrada, valor: toNumber(r.valor),
      abasteceuEstoqueInsumos: false, somenteHistorico: true, origem: r.origem,
    }) },
  { id: "revendedores", rotulo: "revendedores.csv", colecao: COL.revendedores,
    converter: (r) => r.revendedor_id && ({
      _id: r.revendedor_id, nome: r.nome, contato: r.contato || "",
      limiteCredito: toNumber(r.limite_credito) || 0,
      prazoDias: toNumber(r.prazo_dias) || 0,
      formaPagamento: r.forma_pagamento || "",
      saldoDevedor: toNumber(r.saldo_devedor) || 0,
      valorPago: toNumber(r.valor_pago) || 0,
      ativo: normalizarSim(r.ativo), dataCadastro: r.data_cadastro || "",
      lotes: [], estoqueEmPoder: [], amostras: [],
      unidadesEmPoder: 0, valorEmPoder: 0, origem: r.origem || "",
    }) },
  { id: "transferenciasRevendedor", rotulo: "transferencias-revendedor.csv",
    colecao: COL.transferencias,
    converter: (r) => r.transferencia_id && ({
      _id: r.transferencia_id, revendedorId: r.revendedor_id,
      revendedor: r.revendedor, data: r.data,
      // Nome adequado do perfume (mesmo sistema do envase): o lote e a
      // devolução apontam para o item salvo do estoque acabado.
      produto: NOMES_SITE[r.produto] || r.produto,
      nomeOriginal: NOMES_SITE[r.produto] ? r.produto : "",
      tipoProduto: r.tipo || "Perfume", frasco: r.frasco,
      estoqueAcabadoId: slug(r.tipo || "Perfume") + "-" +
        slug(NOMES_SITE[r.produto] || r.produto) + "-" + slug(r.frasco),
      quantidade: toNumber(r.quantidade) || 0,
      precoUnitario: toNumber(r.preco_unitario) || 0,
      total: Math.round((toNumber(r.preco_unitario) || 0) *
        (toNumber(r.quantidade) || 0) * 100) / 100,
      custoUnitario: toNumber(r.custo_unitario) || 0,
      custoItens: Math.round((toNumber(r.custo_unitario) || 0) *
        (toNumber(r.quantidade) || 0) * 100) / 100,
      modalidade: r.modalidade || "prazo", vencimento: r.vencimento || "",
      emPoder: normalizarSim(r.em_poder),
      status: normalizarSim(r.em_poder) ? "em_poder_do_revendedor" : "historico",
      somenteHistorico: true, origem: r.origem || "",
    }) },

];

function telaImportar(view) {
  if (!pode("importar")) { view.innerHTML = semDados("Sem permissão para importar."); return; }
  view.innerHTML = `
    <div class="alert-box" data-aba="importar">Selecione os CSVs da base preparada
      (<em>stockflow-importacao</em>). Os arquivos são lidos neste aparelho e
      gravados no Firestore com IDs fixos — reimportar não duplica.
      Compras entram só como histórico, sem abastecer insumos.</div>
    <div class="import-grid" style="margin-top:14px" data-aba="importar">
      ${IMPORTACOES.map((imp) => `
        <div class="card"><label>${imp.rotulo}
          <input type="file" accept=".csv,text/csv" id="file-${imp.id}"></label>
          <div class="import-status" id="status-${imp.id}"></div></div>`).join("")}
    </div>
    <p style="margin-top:16px" data-aba="importar"><button class="btn btn-gold" id="btn-importar" type="button">
      Importar arquivos selecionados</button></p>
    <div class="import-status" id="import-resultado" data-aba="importar"></div>
    <section class="section" data-aba="nomes"><h2>Corrigir nomes pelo site</h2>
    <div class="card"><p>Troca os nomes vendidos e do estoque acabado pelos
      nomes exatos do catálogo do site (só os iguais/parecidos inequívocos).</p>
    <p><button class="btn btn-gold" id="btn-corrigir-nomes" type="button">
      Corrigir nomes agora</button></p>
    <div class="import-status" id="nomes-resultado"></div></div></section>`;


  $("#btn-corrigir-nomes").addEventListener("click", async () => {
    const btn = $("#btn-corrigir-nomes");
    btn.disabled = true;
    try {
      let nv = 0, ne = 0;
      const ops = [];
      const sauvage = dados.vendas.filter((v) => v.essenciaProduto === "SAUVAGE")
        .sort((a, b) => String(a.data).localeCompare(String(b.data)));
      sauvage.forEach((v, i) => {
        ops.push([COL.vendas, v.id, {
          essenciaProduto: i < Math.floor(sauvage.length / 2)
            ? "Sauvage Elixir" : "Sauvage Eau de Parfum",
          nomeAnterior: "SAUVAGE",
        }]); nv++;
      });
      const khamrah = dados.vendas
        .filter((v) => /^khamrah/i.test(v.essenciaProduto || ""))
        .sort((a, b) => String(a.data).localeCompare(String(b.data)));
      khamrah.forEach((v, i) => {
        ops.push([COL.vendas, v.id, {
          essenciaProduto: i < Math.floor(khamrah.length / 2)
            ? "Khamrah" : "Khamrah Qahwa",
          nomeAnterior: v.essenciaProduto,
        }]); nv++;
      });
      for (const v of dados.vendas) {
        const novo = NOMES_SITE[v.essenciaProduto];
        if (novo && novo !== v.essenciaProduto) {
          ops.push([COL.vendas, v.id, { essenciaProduto: novo, nomeAnterior: v.essenciaProduto }]); nv++;
        }
      }
      for (const i of dados.estoqueAcabado) {
        const novo = NOMES_SITE[i.produto];
        if (novo && novo !== i.produto) {
          ops.push([COL.estoqueAcabado, i.id, { produto: novo, nomeAnterior: i.produto }]); ne++;
        }
      }
      for (let k = 0; k < ops.length; k += 400) {
        const batch = writeBatch(db);
        for (const [col, id, campos] of ops.slice(k, k + 400)) {
          batch.set(doc(db, col, id), campos, { merge: true });
        }
        await batch.commit();
      }
      await setDoc(doc(collection(db, COL.auditoria)), {
        acao: "correcao_nomes_site", usuario: usuario.uid, email: usuario.email,
        vendas: nv, estoque: ne, em: serverTimestamp(),
      }).catch(() => {});
      $("#nomes-resultado").textContent =
        nv + " venda(s) e " + ne + " item(ns) de estoque corrigidos.";
      toast("Nomes corrigidos pelo site.");
      await carregarDados();
    } catch (e) {
      $("#nomes-resultado").textContent = "Erro: " + e.message;
    } finally { btn.disabled = false; }
  });

  const selecionados = {};
  for (const imp of IMPORTACOES) {
    $("#file-" + imp.id).addEventListener("change", async (ev) => {
      const file = ev.target.files[0];
      if (!file) return;
      const registros = parseCSV(await file.text())
        .map(imp.converter).filter(Boolean);
      selecionados[imp.id] = registros;
      $("#status-" + imp.id).textContent = registros.length + " registro(s) prontos.";
    });
  }

  $("#btn-importar").addEventListener("click", async () => {
    const btn = $("#btn-importar");
    const resultado = $("#import-resultado");
    const lotes = IMPORTACOES.filter((imp) => selecionados[imp.id]?.length);
    if (!lotes.length) { toast("Selecione ao menos um CSV."); return; }
    btn.disabled = true;
    try {
      // Revendedores importados entram já com lotes em poder (das
      // transferências marcadas em_poder), sem baixar o acabado.
      if (selecionados.transferenciasRevendedor?.length) {
        const transfs = selecionados.transferenciasRevendedor
          .map(({ _id, ...t }) => ({ id: _id, ...t }));
        const revsBase = (selecionados.revendedores || [])
          .map(({ _id, ...r }) => ({ id: _id, ...r }));
        const idsConhecidos = new Set(revsBase.map((r) => r.id));
        for (const t of transfs) {
          if (!idsConhecidos.has(t.revendedorId)) {
            revsBase.push({ id: t.revendedorId, nome: t.revendedor,
              contato: "", limiteCredito: 0, saldoDevedor: 0, ativo: true,
              dataCadastro: t.data, amostras: [] });
            idsConhecidos.add(t.revendedorId);
          }
        }
        selecionados.revendedores = montarImportacaoRevendedores(revsBase, transfs)
          .map(({ id, ...r }) => ({ _id: id, ...r }));
        if (!lotes.some((i) => i.id === "revendedores")) {
          lotes.unshift(IMPORTACOES.find((i) => i.id === "revendedores"));
        }
      }
      const linhas = [];
      for (const imp of lotes) {
        const registros = selecionados[imp.id];
        for (let i = 0; i < registros.length; i += 400) {
          const batch = writeBatch(db);
          for (const reg of registros.slice(i, i + 400)) {
            const { _id, ...dadosReg } = reg;
            batch.set(doc(db, imp.colecao, _id),
              { ...dadosReg, importadoPor: usuario.uid, importadoEm: serverTimestamp() },
              { merge: true });
          }
          await batch.commit();
        }
        linhas.push(imp.rotulo + ": " + registros.length + " registro(s) importados.");
      }
      await setDoc(doc(collection(db, COL.auditoria)), {
        acao: "importacao_csv", usuario: usuario.uid, email: usuario.email,
        arquivos: lotes.map((i) => i.rotulo), em: serverTimestamp(),
      }).catch(() => {});
      resultado.textContent = linhas.join("\n");
      toast("Importação concluída.");
      await carregarDados();
    } catch (e) {
      resultado.textContent = "Erro na importação: " + e.message;
    } finally {
      btn.disabled = false;
    }
  });
  aplicarAbas(view, [["importar", "Importar CSV"], ["nomes", "Corrigir nomes"]]);
}

/* ---------------- Permissões da equipe ---------------- */

async function telaPermissoes(view) {
  if (!pode("admin")) { view.innerHTML = semDados("Somente o administrador."); return; }
  view.innerHTML = semDados("Carregando usuários…");
  let usuarios = [];
  try {
    const snap = await getDocs(collection(db, COL.usuarios));
    usuarios = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
  } catch (e) {
    view.innerHTML = semDados("Erro ao carregar usuários: " + e.message);
    return;
  }
  view.innerHTML = `
    <div class="alert-box">Cada pessoa da equipe entra com o próprio login e só
      acessa o que estiver marcado aqui. Para liberar alguém novo, a pessoa
      precisa primeiro ter conta no Firebase Authentication; depois o
      documento dela em <em>${COL.usuarios}</em> é criado com o UID dela.</div>
    <div class="list" style="margin-top:14px">
    ${usuarios.map((u) => `
      <article class="row-card" data-uid="${esc(u.uid)}">
        <div class="row-main"><span class="row-title">${esc(u.nome || u.email || u.uid)}
          ${u.admin ? '<span class="badge ok">admin</span>' : ""}</span></div>
        <div class="row-sub">${esc(u.email || "")}</div>
        <div class="perm-row" style="margin-top:10px">
          <label><input type="checkbox" data-campo="ativo" ${u.ativo !== false ? "checked" : ""}> ativo</label>
          ${PERMISSOES.map((p) => `<label><input type="checkbox" data-perm="${p}"
            ${u.permissoes && u.permissoes[p] ? "checked" : ""}> ${p}</label>`).join("")}
        </div>
      </article>`).join("") || semDados("Nenhum usuário cadastrado.")}
    </div>`;
  view.querySelectorAll("[data-uid]").forEach((card) => {
    card.addEventListener("change", async () => {
      const uid = card.dataset.uid;
      const permissoes = {};
      card.querySelectorAll("[data-perm]").forEach((c) => { permissoes[c.dataset.perm] = c.checked; });
      const ativo = card.querySelector("[data-campo=ativo]").checked;
      try {
        await setDoc(doc(db, COL.usuarios, uid), { permissoes, ativo }, { merge: true });
        toast("Permissões atualizadas.");
      } catch (e) { toast("Erro ao salvar: " + e.message); }
    });
  });
}

/* ---------------- Inicialização ---------------- */

$("#btn-google").addEventListener("click", async () => {
  const btn = $("#btn-google");
  if (!auth) { mostrarLogin("Carregando… tente em instantes."); return; }
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    // No PWA instalado (iOS/Android) o popup do Google trava sem erro:
    // vai direto pelo redirecionamento.
    const instalado = window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true;
    if (instalado) {
      await signInWithRedirect(auth, new GoogleAuthProvider());
      return;
    }
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    console.error("Erro no login com Google:", e);
    if (e && (e.code === "auth/popup-blocked" ||
        e.code === "auth/operation-not-supported-in-this-environment")) {
      await signInWithRedirect(auth, new GoogleAuthProvider());
      return;
    }
    mostrarLogin("Não foi possível entrar com o Google. Tente novamente." +
      (e && e.code ? " (" + e.code + ")" : ""));
  } finally {
    btn.disabled = false;
  }
});
$("#form-email").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    await signInWithEmailAndPassword(auth, $("#login-email").value, $("#login-password").value);
  } catch (e) {
    mostrarLogin("E-mail ou senha inválidos, ou usuário sem acesso.");
  }
});
const btnConta = $("#btn-minha-conta");
if (btnConta) btnConta.addEventListener("click", () => navegar("conta"));
const btnMenu = $("#btn-menu");
if (btnMenu) btnMenu.addEventListener("click", () =>
  document.body.classList.toggle("menu-aberto"));
const overlay = $("#menu-overlay");
if (overlay) overlay.addEventListener("click", () =>
  document.body.classList.remove("menu-aberto"));
$("#year-select").addEventListener("change", (ev) => {
  anoSelecionado = Number(ev.target.value);
  navegar(rotaAtual);
});
window.addEventListener("online", atualizarSync);
window.addEventListener("offline", atualizarSync);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("service-worker.js").then((reg) => {
    reg.addEventListener("updatefound", () => {
      const novo = reg.installing;
      if (novo) novo.addEventListener("statechange", () => {
        if (novo.state === "activated" && navigator.serviceWorker.controller) location.reload();
      });
    });
  }).catch(() => {});
}
initFirebase().catch(() => mostrarLogin("Erro ao iniciar o Firebase."));
