import { afterEach, describe, expect, it, vi } from "vitest";
import { createBnaReferenceReader, handlerBnaReference, parseBnaReference } from "../src/modules/bna-reference";

const source = "https://www.bna.com.ar/Personas";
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
function upstream(body: string, url = source) {
  const response = new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

describe("Cotización BNA", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("selecciona venta de USD Billetes y conserva la fecha publicada", () => {
    expect(parseBnaReference(divisas + billetes)).toEqual({
      currency: "USD", referenceCurrency: "ARS", bank: "BNA",
      market: "BILLETES", operation: "SELL", rate: "1630.75",
      quotedAt: "2026-11-28T17:01:00-03:00", source,
    });
  });

  it.each([
    divisas,
    billetes.replace("28/11/2026", "31/11/2026"),
    billetes.replace("28/11/2026", ""),
    billetes.replace("17:01", "25:01"),
    billetes.replace("Venta", "Compra"),
    billetes.replace("Dolar U.S.A", "Euro"),
    ...["", "-1,00", "0,00", "NaN", "1.30,75", "1630.75"].map((value) => billetes.replace("1.630,75", value)),
  ])("rechaza HTML sin una venta válida y fechada de USD Billetes (%#)", (html) => {
    expect(() => parseBnaReference(html + divisas)).toThrow();
  });

  it("agrupa consultas concurrentes y conserva la publicación en caché", async () => {
    const fetchQuote = vi.fn(async () => upstream(billetes));
    const read = createBnaReferenceReader(fetchQuote);
    const [first, second] = await Promise.all([read(), read()]);
    expect(first?.rate).toBe("1630.75");
    expect(second).toEqual(first);
    expect(await read()).toEqual(first);
    expect(fetchQuote).toHaveBeenCalledExactlyOnceWith(source, expect.objectContaining({ redirect: "error" }));
  });

  it("rechaza una respuesta de otra URL aunque replique el HTML", async () => {
    const read = createBnaReferenceReader(async () => upstream(billetes, "https://example.org"));
    expect(await read()).toBeNull();
  });

  it("exige Gerencia o Cómputo y responde con un error controlado si el banco no responde", async () => {
    const fetchQuote = vi.fn().mockRejectedValue(new DOMException("Tiempo agotado", "TimeoutError"));
    vi.stubGlobal("fetch", fetchQuote);
    const get = (role: Parameters<typeof handlerBnaReference>[1]["role"]) =>
      handlerBnaReference(new Request("http://localhost/exchange-rates/bna"), { id: role, role }, ["exchange-rates", "bna"]);
    for (const role of ["JEFE_OBRA", "ADMINISTRACION", "COMPRAS"] as const)
      await expect(get(role)).rejects.toMatchObject({ status: 403 });
    expect(fetchQuote).not.toHaveBeenCalled();
    for (const role of ["GERENCIA", "COMPUTO"] as const)
      await expect(get(role)).rejects.toMatchObject({ status: 503, code: "BNA_REFERENCE_UNAVAILABLE" });
    expect(fetchQuote).toHaveBeenCalledTimes(1);
  });
});
