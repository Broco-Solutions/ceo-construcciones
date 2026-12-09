import { afterEach, describe, expect, it, vi } from "vitest";
import { createBnaReferenceReader, handlerBnaReference, parseBnaReference } from "../src/modules/bna-reference";

const source = "https://www.bna.com.ar/Personas";
const fallbackSource = "https://dolarapi.com/v1/ambito/dolares/bna";
const fallbackQuote = { moneda: "USD", casa: "bna", compra: 775, venta: 800.25, fechaActualizacion: "2026-11-27T20:01:00.000Z" };
const panel = (market: string, seller: string) => `
<div class="tab-pane" id="${market}">
  <table class="table cotizacion">
    <thead><tr><th class="fechaCot">28/11/2026</th><th>Compra</th><th>Venta</th></tr></thead>
    <tbody><tr><td class="tit">Dolar U.S.A</td><td>1570,00</td><td>${seller}</td></tr></tbody>
  </table>
  <a href="#">Ver histórico</a>
  <div class="legal">Hora Actualización: 17:01</div>
</div>`;
const billetes = panel("billetes", "1.630,75");
const divisas = panel("divisas", "1595.0000");
function upstream(body: string, url = source, init?: ResponseInit) {
  const response = new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

function fallback(body = JSON.stringify(fallbackQuote), url = fallbackSource, init?: ResponseInit) {
  return upstream(body, url, { headers: { "content-type": "application/json; charset=utf-8" }, ...init });
}

describe("Cotización BNA", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("selecciona venta de USD Billetes y conserva la fecha publicada", () => {
    expect(parseBnaReference(divisas + billetes)).toEqual({
      currency: "USD", referenceCurrency: "ARS", bank: "BNA",
      market: "BILLETES", operation: "SELL", rate: "1630.75",
      quotedAt: "2026-11-28T17:01:00-03:00", source,
    });
  });

  it("lee la variante observada en BNA con fecha sin cero inicial y nota legal posterior", () => {
    const html = billetes
      .replace('class="tab-pane"', 'class="tab-pane fade in active"')
      .replace("28/11/2026", "4/12/2026")
      .replace("1.630,75", "1645,00")
      .replace("17:01", "17:03")
      .replace("</tbody>", '<tr><td>Euro</td><td>1715,00</td><td>1825,00</td></tr></tbody>')
      .replace("17:03</div>", '17:03</div>\n<div class="legal">(*) cotización cada 100 unidades.</div>');
    expect(parseBnaReference(html + divisas)).toMatchObject({
      market: "BILLETES", operation: "SELL", rate: "1645.00", quotedAt: "2026-12-04T17:03:00-03:00",
    });
  });

  it.each([
    divisas,
    billetes.replace("28/11/2026", "31/11/2026"),
    billetes.replace("28/11/2026", ""),
    billetes.replace("17:01", "25:01"),
    billetes.replace("Venta", "Compra"),
    billetes.replace("Dolar U.S.A", "Euro"),
    billetes.replace(/(<tr><td.+?<\/tr>)/, "$1$1"),
    ...["", "-1,00", "0,00", "NaN", "1.30,75", "1630.75"].map((value) => billetes.replace("1.630,75", value)),
  ])("rechaza HTML sin una venta válida y fechada de USD Billetes (%#)", (html) => {
    expect(() => parseBnaReference(html + divisas)).toThrow();
  });

  it("agrupa consultas concurrentes y conserva la publicación en caché", async () => {
    vi.useFakeTimers();
    const fetchQuote = vi.fn(async () => upstream(billetes));
    const read = createBnaReferenceReader(fetchQuote);
    const [first, second] = await Promise.all([read(), read()]);
    expect(first?.rate).toBe("1630.75");
    expect(second).toEqual(first);
    vi.advanceTimersByTime(15 * 60_000 - 1);
    expect(await read()).toEqual(first);
    expect(fetchQuote).toHaveBeenCalledExactlyOnceWith(source, expect.objectContaining({ redirect: "manual" }));
    vi.advanceTimersByTime(1);
    expect(await read()).toEqual(first);
    expect(fetchQuote).toHaveBeenCalledTimes(2);
  });

  it("rechaza una respuesta de otra URL aunque replique el HTML", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const read = createBnaReferenceReader(async () => upstream(billetes, "https://example.org"));
    expect(await read()).toBeNull();
    expect(log).toHaveBeenCalledWith("bna_reference_failed", expect.objectContaining({ reason: "unexpected_url" }));
  });

  it.each([
    ["HTTP 403", () => upstream("", source, { status: 403 })],
    ["HTTP 503", () => upstream("", source, { status: 503 })],
    ["HTML incompatible", () => upstream(divisas)],
  ] as const)("consulta DolarApi tras recibir %s de BNA", async (_label, fail) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const failed = fail();
    const fetchQuote = vi.fn(async (url) => url === source ? failed : fallback());
    const read = createBnaReferenceReader(fetchQuote);

    expect(await read()).toEqual({
      currency: "USD", referenceCurrency: "ARS", bank: "BNA", market: "BILLETES",
      operation: "SELL", rate: "800.25", quotedAt: fallbackQuote.fechaActualizacion, source: fallbackSource,
    });
    expect(fetchQuote.mock.calls.map(([url]) => url)).toEqual([source, fallbackSource]);
    expect(error).toHaveBeenCalledWith("bna_reference_failed", expect.objectContaining({ source, status: failed.status }));
    expect(info).toHaveBeenCalledWith("bna_reference_fallback_used", { source: fallbackSource, phase: "parse", status: 200 });
  });

  it("consulta DolarApi cuando vence el timeout oficial y acota el tiempo de ambas solicitudes", async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((duration) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("Tiempo agotado", "TimeoutError")), duration);
      return controller.signal;
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchQuote = vi.fn<typeof fetch>(async (url, init) => {
      if (url === fallbackSource) return fallback();
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    });
    const result = createBnaReferenceReader(fetchQuote)();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ source: fallbackSource, rate: "800.25" });
    expect(timeout.mock.calls).toEqual([[5_000], [3_000]]);
    expect(log).toHaveBeenCalledWith("bna_reference_failed", expect.objectContaining({ source, reason: "timeout" }));
  });

  it.each([
    ["moneda distinta", { moneda: "EUR" }],
    ["casa distinta", { casa: "oficial" }],
    ...[null, "800", -1, 0].map((venta) => [`venta ${JSON.stringify(venta)}`, { venta }] as const),
    ...["ayer", "2026-11-27T20:01:00", "2026-02-30T20:01:00Z", "2026-11-27T20:01:00+15:99"]
      .map((fechaActualizacion) => [`fecha ${fechaActualizacion}`, { fechaActualizacion }] as const),
  ] as const)("rechaza la cotización alternativa con %s", async (_label, fields) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const read = createBnaReferenceReader(async (url) => url === source
      ? upstream("", source, { status: 403 })
      : fallback(JSON.stringify({ ...fallbackQuote, ...fields })));
    expect(await read()).toBeNull();
    expect(log).toHaveBeenLastCalledWith("bna_reference_failed", {
      source: fallbackSource, reason: "invalid_quote", phase: "parse", status: 200,
    });
  });

  it.each([
    ["invalid_json", () => fallback("<html>")],
    ["invalid_quote", () => fallback(JSON.stringify(fallbackQuote).replace("800.25", "1e400"))],
    ["unexpected_url", () => fallback(undefined, `${fallbackSource}/`)],
    ["unexpected_content_type", () => fallback(undefined, fallbackSource, { headers: { "content-type": "application/json-p" } })],
    ["redirect_not_allowed", () => fallback("", fallbackSource, { status: 302, headers: { location: source } })],
    ["http_error", () => fallback(undefined, fallbackSource, { status: 503 })],
  ] as const)("rechaza una respuesta alternativa con %s", async (reason, response) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchQuote = vi.fn(async (url) => url === source ? upstream("", source, { status: 403 }) : response());
    expect(await createBnaReferenceReader(fetchQuote)()).toBeNull();
    expect(fetchQuote).toHaveBeenLastCalledWith(fallbackSource, expect.objectContaining({ redirect: "manual" }));
    expect(log).toHaveBeenLastCalledWith("bna_reference_failed", expect.objectContaining({ source: fallbackSource, reason }));
  });

  it("agrupa el intento alternativo, guarda su fuente y vuelve a intentar BNA al vencer la caché", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchQuote = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(upstream("", source, { status: 403 }))
      .mockResolvedValueOnce(fallback())
      .mockResolvedValueOnce(upstream(billetes));
    const read = createBnaReferenceReader(fetchQuote);
    const [first, second] = await Promise.all([read(), read()]);
    expect(first).toMatchObject({ source: fallbackSource, rate: "800.25" });
    expect(second).toEqual(first);
    vi.advanceTimersByTime(15 * 60_000 - 1);
    expect(await read()).toEqual(first);
    expect(fetchQuote).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(await read()).toMatchObject({ source, rate: "1630.75" });
    expect(fetchQuote.mock.calls.map(([url]) => url)).toEqual([source, fallbackSource, source]);
  });

  it.each([
    ["redirect_not_allowed", () => upstream("", source, { status: 302, headers: { location: "https://example.org" } })],
    ["http_error", () => upstream("", source, { status: 503 })],
    ["unexpected_content_type", () => upstream(billetes, source, { headers: { "content-type": "application/json" } })],
    ["incompatible_html", () => upstream(divisas)],
    ["invalid_quote", () => upstream(billetes.replace("17:01", "25:01"))],
    ["timeout", () => { throw new DOMException("Tiempo agotado", "TimeoutError"); }],
    ["connection_error", () => { throw new TypeError("fetch failed"); }],
  ] as const)("registra %s una vez por intento y conserva la caché negativa un minuto", async (reason, fail) => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchQuote = vi.fn(async (url) => url === source ? fail() : fallback("", fallbackSource, { status: 503 }));
    const read = createBnaReferenceReader(fetchQuote);
    expect(await Promise.all([read(), read()])).toEqual([null, null]);
    vi.advanceTimersByTime(59_999);
    expect(await read()).toBeNull();
    expect(fetchQuote).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenNthCalledWith(1, "bna_reference_failed", expect.objectContaining({ source, reason }));
    expect(log).toHaveBeenNthCalledWith(2, "bna_reference_failed", {
      source: fallbackSource, reason: "http_error", phase: "headers", status: 503,
    });
    vi.advanceTimersByTime(1);
    fetchQuote.mockResolvedValueOnce(upstream(billetes));
    expect((await read())?.rate).toBe("1630.75");
    expect(fetchQuote).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("exige Gerencia o Cómputo y responde con un 503 controlado si fallan ambas fuentes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchQuote = vi.fn().mockRejectedValue(new DOMException("Tiempo agotado", "TimeoutError"));
    vi.stubGlobal("fetch", fetchQuote);
    const get = (role: Parameters<typeof handlerBnaReference>[1]["role"]) =>
      handlerBnaReference(new Request("http://localhost/exchange-rates/bna"), { id: role, role }, ["exchange-rates", "bna"]);
    for (const role of ["JEFE_OBRA", "ADMINISTRACION", "COMPRAS"] as const)
      await expect(get(role)).rejects.toMatchObject({ status: 403 });
    expect(fetchQuote).not.toHaveBeenCalled();
    for (const role of ["GERENCIA", "COMPUTO"] as const)
      await expect(get(role)).rejects.toMatchObject({ status: 503, code: "BNA_REFERENCE_UNAVAILABLE" });
    expect(fetchQuote.mock.calls.map(([url]) => url)).toEqual([source, fallbackSource]);
  });
});
