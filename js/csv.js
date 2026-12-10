// Parser CSV mínimo (aspas, vírgulas dentro de aspas, BOM, CRLF).
// Usado pelo importador local; nenhum dado vem embutido no app.

export function parseCSV(text) {
  const src = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  if (!rows.length) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = (r[idx] ?? "").trim(); });
    return obj;
  });
}

// pt-BR estrito: 1.000 = 1000 (ponto de milhar), 1,5 = 1.5,
// 1.234,56 = 1234.56, 1.5 = 1.5 (ponto decimal sem grupo de 3).
// Texto com letras/parênteses é inválido (null), nunca vira número parcial.
export function toNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/^R\$\s*/i, "");
  if (!/^-?(\d{1,3}(\.\d{3})+(,\d+)?|\d+(,\d+)?|\d+\.\d+)$/.test(s)) return null;
  const n = s.includes(",")
    ? Number(s.replace(/\./g, "").replace(",", "."))
    : /^-?\d{1,3}(\.\d{3})+$/.test(s)
      ? Number(s.replace(/\./g, ""))
      : Number(s);
  return Number.isFinite(n) ? n : null;
}

// IDs de documento determinísticos: reimportar não duplica.
export function slug(s) {
  return String(s || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "sem-nome";
}
