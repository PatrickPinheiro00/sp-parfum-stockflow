// SP Parfum StockFlow — primeira versão funcional.
// GitHub Pages (PWA) + Firebase Auth/Firestore (login, permissões,
// dados e sincronização offline). Nenhum dado pessoal embutido no app:
// clientes/vendas/compras entram pelo importador local, só para
// usuário autorizado, e compras históricas NÃO abastecem insumos.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signInWithEmailAndPassword,
  onAuthStateChanged, signOut, setPersistence, browserLocalPersistence,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, collection, getDocs, writeBatch,
  enableIndexedDbPersistence, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { parseCSV, toNumber, slug } from "./csv.js";
import { computeKPIs, availableYears } from "./kpi.js";

const ADMIN_EMAIL = "patrick.pinheiro00@gmail.com";
const COL = {
  usuarios: "stockflow_usuarios",
  clientes: "stockflow_clientes",
  vendas: "stockflow_vendas",
  compras: "stockflow_compras",
  comprasItens: "stockflow_compras_itens",
  estoqueAcabado: "stockflow_estoque_acabado",
  auditoria: "stockflow_auditoria",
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
let dados = { clientes: [], vendas: [], compras: [], comprasItens: [], estoqueAcabado: [] };
let dadosCarregados = false;
let anoSelecionado = new Date().getFullYear();
let rotaAtual = "inicio";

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
}

async function onAuthChange(user) {
  usuario = user;
  $("#auth-loading").hidden = true;
  if (!user) { mostrarLogin(); return; }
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
  if (String(user.email || "").toLowerCase() === ADMIN_EMAIL) {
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
  try {
    [dados.clientes, dados.vendas, dados.compras, dados.comprasItens, dados.estoqueAcabado] = await Promise.all([
      ler(COL.clientes, pode("clientes") || pode("dashboard")),
      ler(COL.vendas, pode("vendas") || pode("dashboard")),
      ler(COL.compras, pode("compras") || pode("dashboard")),
      ler(COL.comprasItens, pode("compras")),
      ler(COL.estoqueAcabado, pode("estoque") || pode("dashboard")),
    ]);
    dadosCarregados = true;
    $("#sync-label").textContent = navigator.onLine ? "Sincronizado" : "Offline — dados locais";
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

/* ---------------- Navegação ---------------- */

const ROTAS = [
  { id: "inicio", rotulo: "Início", permissao: "dashboard" },
  { id: "vendas", rotulo: "Vendas", permissao: "vendas" },
  { id: "estoque", rotulo: "Estoque", permissao: "estoque" },
  { id: "financeiro", rotulo: "Financeiro", permissao: "financeiro" },
  { id: "mais", rotulo: "Mais", permissao: null },
  { id: "clientes", rotulo: "Clientes", permissao: "clientes", secundaria: true },
  { id: "compras", rotulo: "Compras", permissao: "compras", secundaria: true },
  { id: "importar", rotulo: "Importar dados", permissao: "importar", secundaria: true },
  { id: "permissoes", rotulo: "Permissões", permissao: "admin", secundaria: true },
];

function montarNavegacao() {
  const principais = ROTAS.filter((r) => !r.secundaria && (!r.permissao || pode(r.permissao)));
  $("#bottom-nav").innerHTML = principais.map((r) =>
    `<button type="button" data-rota="${r.id}">${r.rotulo}</button>`).join("");
  const laterais = ROTAS.filter((r) => !r.permissao || pode(r.permissao));
  $("#sidebar-nav").innerHTML = laterais.map((r) =>
    `<button type="button" data-rota="${r.id}">${r.rotulo}</button>`).join("");
  document.querySelectorAll("[data-rota]").forEach((b) =>
    b.addEventListener("click", () => navegar(b.dataset.rota)));
}

function navegar(rota) {
  rotaAtual = rota;
  document.querySelectorAll("[data-rota]").forEach((b) =>
    b.classList.toggle("active", b.dataset.rota === rota));
  const def = ROTAS.find((r) => r.id === rota);
  $("#view-title").textContent = def ? def.rotulo : "StockFlow";
  const view = $("#view");
  const telas = {
    inicio: telaDashboard, vendas: telaVendas, estoque: telaEstoque,
    financeiro: telaFinanceiro, mais: telaMais, clientes: telaClientes,
    compras: telaCompras, importar: telaImportar, permissoes: telaPermissoes,
  };
  (telas[rota] || telaDashboard)(view);
  view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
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
      ${pode("importar") ? 'Use <em>Mais → Importar dados</em> para cadastrar clientes, vendas e o histórico de compras.' : "Peça ao administrador para importar a base."}</div>`;
    return;
  }
  const k = computeKPIs(dados, anoSelecionado);
  const maxMes = Math.max(...k.meses.map((m) => m.faturamento), 1);
  const mesesNomes = ["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"];
  view.innerHTML = `
    <div class="kpi-grid">
      ${kpiCard("Faturamento " + k.ano, brl(k.faturamento), "mês a mês abaixo")}
      ${kpiCard("Recebido " + k.ano, brl(k.recebido), "entrada de caixa registrada")}
      ${kpiCard("Vendas " + k.ano, String(k.numeroVendas),
        k.ticketMedio ? "ticket médio " + brl(k.ticketMedio) : "")}
      ${kpiCard("A receber (clientes)", brl(k.aReceberClientes),
        k.vendasAbertas ? { texto: k.vendasAbertas + " venda(s) com saldo aberto", alerta: true } : "sem saldo aberto")}
      ${kpiCard("Clientes novos " + k.ano, String(k.clientesNovos),
        k.taxaRecompra !== null ? "recompra " + Math.round(k.taxaRecompra * 100) + "% de " + k.totalClientes + " clientes" : "")}
      ${kpiCard("Descontos em compras " + k.ano, brl(k.descontosCompras),
        k.numeroCompras + " compra(s) · fretes " + brl(k.fretesCompras))}
      ${kpiCard("Lucro bruto / líquido", null, "despesas e perdas zeradas; falta custo por lote", true)}
      ${dados.estoqueAcabado.length
        ? kpiCard("Estoque acabado", dados.estoqueAcabado.reduce((s, i) => s + (i.quantidade || 0), 0) + " un",
            brl(dados.estoqueAcabado.reduce((s, i) => s + (i.valorCustoTotal || 0), 0)) + " a custo")
        : kpiCard("Estoque acabado", null, "importe estoque-acabado.csv", true)}
      ${kpiCard("Valor em insumos", brl(0), "nenhum insumo em estoque")}
      ${kpiCard("Giro de estoque (semestre)", null, "depende do custo dos itens vendidos", true)}
      ${dados.estoqueAcabado.length
        ? kpiCard("Abaixo do mínimo (5)", String(dados.estoqueAcabado.filter((i) => (i.quantidade || 0) < 5).length), "produtos acabados")
        : kpiCard("Abaixo do mínimo", null, "depende do estoque acabado", true)}
      ${kpiCard("Perdas " + k.ano, brl(0), "sem perdas no período")}
      ${kpiCard("Recebido por forma", brl(k.recebidoPorForma.pix + k.recebidoPorForma.dinheiro + k.recebidoPorForma.prazo), "Pix " + brl(k.recebidoPorForma.pix) + " · dinheiro " + brl(k.recebidoPorForma.dinheiro) + " · prazo " + brl(k.recebidoPorForma.prazo) + " · sem forma " + brl(k.recebidoPorForma.naoInformado))}
    </div>

    <section class="section"><h2>Vendas por tipo e canal · ${k.ano}</h2>
      <div class="card"><p>Ativa ${k.vendasPorTipo.ativa} · Receptiva ${k.vendasPorTipo.receptiva} · Recompra ${k.vendasPorTipo.recompra}</p>
      <p>${Object.entries(k.vendasPorCanal).map(([c,n]) => esc(c) + " " + n).join(" · ")}</p></div>
    </section>

    <section class="section"><h2>Faturamento mês a mês · ${k.ano}</h2>
      <div class="card"><div class="bars">
        ${k.meses.map((m) => `<div class="bar-col" title="${mesesNomes[m.mes - 1]}: ${brl(m.faturamento)}">
          <div class="bar${m.faturamento === maxMes && maxMes > 0 ? " peak" : ""}"
               style="height:${Math.max(2, Math.round(m.faturamento / maxMes * 100))}%"></div>
          <span class="bar-label">${mesesNomes[m.mes - 1]}</span></div>`).join("")}
      </div></div>
    </section>

    <section class="section"><h2>Ações rápidas</h2>
      <div class="quick">
        <button type="button" class="primary" data-ir="vendas">Vendas</button>
        <button type="button" data-ir="clientes">Clientes</button>
        <button type="button" data-ir="compras">Compras</button>
        <button type="button" data-ir="financeiro">Financeiro</button>
      </div>
    </section>

    <section class="section"><h2>Mais vendidos · ${k.ano}</h2>
      <div class="card">${k.ranking.length
        ? `<ol class="rank">${k.ranking.map((r) =>
            `<li><span>${esc(r.nome)}</span><span>${r.quantidade} · ${brl(r.valor)}</span></li>`).join("")}</ol>`
        : semDados("Sem vendas neste ano.")}</div>
    </section>`;
  view.querySelectorAll("[data-ir]").forEach((b) =>
    b.addEventListener("click", () => navegar(b.dataset.ir)));
}

/* ---------------- Vendas ---------------- */

function badgePagamento(v) {
  const s = (v.statusPagamento || "").toLowerCase();
  const cls = s === "pago" ? "ok" : (s === "pendente" ? "warn" : "");
  return v.statusPagamento ? `<span class="badge ${cls}">${esc(v.statusPagamento)}</span>` : "";
}

function telaVendas(view) {
  const situacoes = [...new Set(dados.vendas.map((v) => v.situacaoVenda).filter(Boolean))].sort();
  view.innerHTML = `
    <div class="toolbar">
      <label>Buscar<input id="v-busca" type="search" placeholder="Cliente, essência…"></label>
      <label>Ano<select id="v-ano"><option value="">Todos</option>
        ${availableYears(dados.vendas, []).map((a) => `<option>${a}</option>`).join("")}</select></label>
      <label>Pagamento<select id="v-pag"><option value="">Todos</option>
        <option>Pago</option><option>Pendente</option></select></label>
      <label>Situação<select id="v-sit"><option value="">Todas</option>
        ${situacoes.map((s) => `<option>${esc(s)}</option>`).join("")}</select></label>
    </div>
    <div class="totals" id="v-totais"></div>
    <div class="list" id="v-lista"></div>`;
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
          ${v.situacaoVenda ? "· " + esc(v.situacaoVenda) : ""}
          ${v.saldo > 0.005 ? "· saldo " + brl(v.saldo) : ""}</div>
      </article>`).join("") || semDados("Nenhuma venda encontrada.");
  };
  ["v-busca", "v-ano", "v-pag", "v-sit"].forEach((id) =>
    $("#" + id).addEventListener("input", render));
  render();
}

/* ---------------- Clientes ---------------- */

function telaClientes(view) {
  view.innerHTML = `
    <div class="toolbar"><label>Buscar cliente
      <input id="c-busca" type="search" placeholder="Nome…"></label></div>
    <div class="totals" id="c-totais"></div>
    <div class="list" id="c-lista"></div>`;
  const render = () => {
    const busca = $("#c-busca").value.toLowerCase();
    const lista = dados.clientes
      .filter((c) => !busca || (c.nome + " " + (c.variacoesNome || "")).toLowerCase().includes(busca))
      .sort((a, b) => (b.totalComprado || 0) - (a.totalComprado || 0));
    $("#c-totais").innerHTML = `<span><strong>${lista.length}</strong> cliente(s)</span>`;
    $("#c-lista").innerHTML = lista.slice(0, 300).map((c) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(c.nome)}
          ${c.saldoAberto > 0.005 ? `<span class="badge warn">saldo ${brl(c.saldoAberto)}</span>` : ""}</span>
        <span class="row-value">${brl(c.totalComprado)}</span></div>
        <div class="row-sub">${c.quantidadeVendas || 0} compra(s) · última ${dataBR(c.ultimaCompra)}
          ${c.vendasPendentes ? "· " + c.vendasPendentes + " pendente(s)" : ""}</div>
      </article>`).join("") || semDados("Nenhum cliente encontrado.");
  };
  $("#c-busca").addEventListener("input", render);
  render();
}

/* ---------------- Compras (histórico) ---------------- */

function telaCompras(view) {
  const lista = [...dados.compras].sort((a, b) => (b.data || "").localeCompare(a.data || ""));
  const total = lista.reduce((s, c) => s + (c.totalRegistrado || 0), 0);
  view.innerHTML = `
    <div class="alert-box">Compras importadas são <strong>somente registro histórico</strong>:
      não abasteceram o estoque de insumos.</div>
    <div class="totals" style="margin-top:14px">
      <span><strong>${lista.length}</strong> compra(s)</span>
      <span>Total registrado <strong>${brl(total)}</strong></span></div>
    <div class="list">${lista.map((c) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(c.fornecedorRegistrado || "Fornecedor não anotado")}</span>
        <span class="row-value">${brl(c.totalRegistrado)}</span></div>
        <div class="row-sub">${dataBR(c.data)} · ${c.quantidadeItens || 0} item(ns)
          ${c.pagamentoRegistrado ? "· " + esc(c.pagamentoRegistrado) : ""}
          ${c.desconto ? "· desconto " + brl(c.desconto) : ""}
          ${c.frete ? "· frete " + brl(c.frete) : ""}</div>
      </article>`).join("") || semDados("Nenhuma compra registrada.")}</div>`;
}

/* ---------------- Estoque / Financeiro / Mais ---------------- */

function telaEstoque(view) {
  const lista = [...dados.estoqueAcabado].sort((a, b) =>
    (a.tipo + a.produto + a.frasco).localeCompare(b.tipo + b.produto + b.frasco));
  const unidades = lista.reduce((s, i) => s + (i.quantidade || 0), 0);
  const custo = lista.reduce((s, i) => s + (i.valorCustoTotal || 0), 0);
  view.innerHTML = `
    <div class="alert-box">Estoque acabado importado do Base44. Insumos, produção,
      âmbar e envasamento serão alimentados pelo fluxo nas próximas etapas;
      as compras históricas não abasteceram insumos.</div>
    <div class="totals" style="margin-top:14px">
      <span><strong>${lista.length}</strong> linha(s)</span>
      <span><strong>${unidades}</strong> unidade(s)</span>
      <span>Custo <strong>${brl(custo)}</strong></span></div>
    <div class="toolbar"><label>Buscar produto
      <input id="e-busca" type="search" placeholder="Nome, tipo ou frasco…"></label></div>
    <div class="list" id="e-lista"></div>
    <section class="section"><h2>Próximos módulos do fluxo</h2><div class="menu-list">
      <button type="button" disabled>Insumos<span>cadastro e saldo por etapa de uso</span></button>
      <button type="button" disabled>Produção e maceração<span>perfume 15 dias; demais sem maceramento</span></button>
      <button type="button" disabled>Estoque âmbar e envasamento<span>custo real por lote</span></button>
    </div></section>`;
  const render = () => {
    const busca = $("#e-busca").value.toLowerCase();
    const filtrada = lista.filter((i) => !busca ||
      (i.tipo + " " + i.produto + " " + i.frasco).toLowerCase().includes(busca));
    $("#e-lista").innerHTML = filtrada.slice(0, 300).map((i) => `
      <article class="row-card">
        <div class="row-main"><span class="row-title">${esc(i.produto)}
          ${i.quantidade < 5 ? '<span class="badge warn">abaixo de 5</span>' : ""}</span>
        <span class="row-value">${i.quantidade || 0} un</span></div>
        <div class="row-sub">${esc(i.tipo)} · ${esc(i.frasco)} · custo ${brl(i.custoUnitario)}
          · venda ${brl(i.precoVenda)} · ${esc(i.status)}</div>
      </article>`).join("") || semDados("Nenhum item de estoque acabado importado.");
  };
  $("#e-busca").addEventListener("input", render);
  render();
}

function telaFinanceiro(view) {
  const k = computeKPIs(dados, anoSelecionado);
  const abertas = dados.vendas.filter((v) => (v.saldo || 0) > 0.005)
    .sort((a, b) => (a.data || "").localeCompare(b.data || ""));
  view.innerHTML = `
    <div class="kpi-grid">
      ${kpiCard("Recebido " + k.ano, brl(k.recebido), "entrada de caixa registrada")}
      ${kpiCard("A receber (clientes)", brl(k.aReceberClientes),
        { texto: k.vendasAbertas + " venda(s) com saldo", alerta: k.vendasAbertas > 0 })}
      ${kpiCard("Compras registradas " + k.ano, brl(k.totalCompras), "somente histórico")}
      ${kpiCard("Descontos obtidos " + k.ano, brl(k.descontosCompras), "rastreáveis por compra")}
    </div>
    <section class="section"><h2>Vendas com saldo aberto</h2>
      <div class="list">${abertas.map((v) => `
        <article class="row-card">
          <div class="row-main"><span class="row-title">${esc(v.cliente)}${badgePagamento(v)}</span>
          <span class="row-value">${brl(v.saldo)}</span></div>
          <div class="row-sub">${dataBR(v.data)} · ${esc(v.essenciaProduto)} · ${esc(v.tamanho)}
            · total ${brl(v.precoVenda)} · recebido ${brl(v.entradaCaixa)}</div>
        </article>`).join("") || semDados("Nenhum saldo aberto.")}</div>
    </section>`;
}

function telaMais(view) {
  const itens = [
    ["clientes", "Clientes", dados.clientes.length + " cadastrado(s)"],
    ["compras", "Compras", "histórico, sem abastecer insumos"],
    ["importar", "Importar dados", "clientes, vendas, compras e estoque via CSV local"],
    ["permissoes", "Permissões", "acesso individual da equipe"],
  ].filter(([id]) => { const r = ROTAS.find((x) => x.id === id); return !r.permissao || pode(r.permissao); });
  view.innerHTML = `<div class="menu-list">
    ${itens.map(([id, rotulo, sub]) =>
      `<button type="button" data-ir="${id}">${rotulo}<span>${esc(sub)}</span></button>`).join("")}
    <button type="button" id="btn-signout">Sair<span>${esc(usuario ? usuario.email : "")}</span></button>
  </div>`;
  view.querySelectorAll("[data-ir]").forEach((b) =>
    b.addEventListener("click", () => navegar(b.dataset.ir)));
  $("#btn-signout").addEventListener("click", () => signOut(auth));
}

/* ---------------- Importador local de CSVs ----------------
   Os arquivos ficam no aparelho de quem importa; nada é embutido no
   app. IDs determinísticos: reimportar atualiza, não duplica.
   Compras entram como histórico e NÃO abastecem insumos. */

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
      _id: r.linha_planilha
        ? "VEN-" + r.linha_planilha + "-" + (r.venda_id_origem || "sem-id")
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
];

function telaImportar(view) {
  if (!pode("importar")) { view.innerHTML = semDados("Sem permissão para importar."); return; }
  view.innerHTML = `
    <div class="alert-box">Selecione os CSVs da base preparada
      (<em>stockflow-importacao</em>). Os arquivos são lidos neste aparelho e
      gravados no Firestore com IDs fixos — reimportar não duplica.
      Compras entram só como histórico, sem abastecer insumos.</div>
    <div class="import-grid" style="margin-top:14px">
      ${IMPORTACOES.map((imp) => `
        <div class="card"><label>${imp.rotulo}
          <input type="file" accept=".csv,text/csv" id="file-${imp.id}"></label>
          <div class="import-status" id="status-${imp.id}"></div></div>`).join("")}
    </div>
    <p style="margin-top:16px"><button class="btn btn-gold" id="btn-importar" type="button">
      Importar arquivos selecionados</button></p>
    <div class="import-status" id="import-resultado"></div>`;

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
  if (btn.disabled) return;
  btn.disabled = true;
  try {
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
$("#btn-signout-side").addEventListener("click", () => signOut(auth));
$("#year-select").addEventListener("change", (ev) => {
  anoSelecionado = Number(ev.target.value);
  navegar(rotaAtual);
});
window.addEventListener("online", () => { $("#sync-label").textContent = "Sincronizado"; });
window.addEventListener("offline", () => { $("#sync-label").textContent = "Offline — dados locais"; });

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("service-worker.js").catch(() => {});
}
initFirebase().catch(() => mostrarLogin("Erro ao iniciar o Firebase."));
