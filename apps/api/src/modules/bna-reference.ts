import { requireRoles, type Actor } from "../core/auth";
import { ApiError } from "../core/errors";
import { ok } from "./shared";

const source = "https://www.bna.com.ar/Personas";
const unavailableMessage = "No se pudo obtener la cotización de referencia del Banco Nación.";

export function parseBnaReference(html: string) {
  // BNA publica la tabla y su hora en el panel Billetes, antes del panel Divisas.
  const panel = /<div\b[^>]*\sid\s*=["']billetes["'][^>]*>\s*<table\b[^>]*>([\s\S]*?)<\/table\s*>([\s\S]*?)<\/div\s*>/i.exec(html);
  if (!panel) throw new Error(unavailableMessage);
  const cells = (fragment: string, tag: "th" | "td") =>
    Array.from(
      fragment.matchAll(new RegExp(`<${tag}\\b[^>]*>([^<]*)<\\/${tag}\\s*>`, "gi")),
      ([, value]) => value.trim(),
    );
  const headers = cells(panel[1], "th");
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(headers[0] ?? "");
  const time = /Hora\s+Actualizaci(?:ó|&oacute;)n:\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*$/i.exec(panel[2]);
  const usdRows = Array.from(panel[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi), ([, row]) => cells(row, "td"))
    .filter(([label]) => /^D[oó]lar U\.S\.A\.?$/i.test(label ?? ""));
  if (!date || !time || headers.length !== 3 || headers[1] !== "Compra" || headers[2] !== "Venta" ||
      usdRows.length !== 1 || usdRows[0].length !== 3) throw new Error(unavailableMessage);

  const seller = usdRows[0][2];
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/.test(seller) || !/[1-9]/.test(seller))
    throw new Error(unavailableMessage);

  const [, day, month, year] = date;
  const calendarDate = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const midnight = new Date(`${calendarDate}T00:00:00Z`);
  if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(calendarDate))
    throw new Error(unavailableMessage);

  return {
    currency: "USD",
    referenceCurrency: "ARS",
    bank: "BNA",
    market: "BILLETES",
    operation: "SELL",
    rate: seller.replaceAll(".", "").replace(",", "."),
    quotedAt: `${calendarDate}T${time[1]}:00-03:00`,
    source,
  } as const;
}

type Quote = ReturnType<typeof parseBnaReference>;

export function createBnaReferenceReader(fetchQuote: typeof fetch = (...args) => fetch(...args)) {
  let cached: { value: Quote | null; expiresAt: number } | undefined;
  let pending: Promise<Quote | null> | undefined;
  return async () => {
    if (cached && Date.now() < cached.expiresAt) return cached.value;
    pending ??= (async () => {
      let value: Quote | null = null;
      try {
        const response = await fetchQuote(source, {
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(5_000),
        });
        if (response.ok && response.url === source &&
            /^text\/html\b/i.test(response.headers.get("content-type") ?? ""))
          value = parseBnaReference(await response.text());
      } catch {
        // La comparación se omite si el banco no responde o cambia el formato.
      }
      cached = { value, expiresAt: Date.now() + (value ? 15 * 60_000 : 60_000) };
      return value;
    })().finally(() => { pending = undefined; });
    return pending;
  };
}

const readBnaReference = createBnaReferenceReader();

export async function handlerBnaReference(request: Request, actor: Actor, segments: string[]) {
  if (request.method !== "GET" || segments.length !== 2 ||
      segments[0] !== "exchange-rates" || segments[1] !== "bna") return null;
  requireRoles(actor, "GERENCIA", "COMPUTO");
  const quote = await readBnaReference();
  if (!quote) throw new ApiError(503, "BNA_REFERENCE_UNAVAILABLE", unavailableMessage);
  return ok(quote);
}
