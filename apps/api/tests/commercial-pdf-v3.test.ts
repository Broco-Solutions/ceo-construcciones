import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { calculateCommercial } from "../src/modules/commercial-domain";
import { commercialPdf } from "../src/modules/commercial-pdf";
import { pdfEvidence, pdfFixture, pdfText } from "./helpers/pdf-fixture";

describe("PDF comercial CEO V3", () => {
  it.each([
    ["EXCLUDED", "ARS", "$ 10.000.000,00 + IVA"],
    ["INCLUDED", "USD", "USD 10.000.000,00 IVA incluido"],
    [
      "UNSPECIFIED",
      "ARS",
      "$ 10.000.000,00 Tratamiento de IVA no especificado",
    ],
  ] as const)(
    "informa %s en %s con el mismo total comercial",
    async (taxBasis, currency, total) => {
      const { content, header } = pdfFixture();
      const calculation = calculateCommercial({
        ...content,
        currency,
        taxBasis,
        markup: "0",
        lines: [
          {
            ...content.lines[0],
            quantity: "2.5",
            laborUnitCost: "3712345",
            directUnitCost: "287655",
          },
        ],
      });
      expect(calculation.commercialTotal).toBe("10000000.00");
      const bytes = await commercialPdf(
        calculation,
        {
          ...header,
          pdfTemplateVersion: 3,
          issuedAt: "2026-10-01T02:30:00.000Z",
          client: {
            name: "Comitente Peña",
            taxId: "CUIT-PRIVADO",
            address: "Domicilio privado",
          },
          work: { name: "Obra Álvarez", address: "Dirección de obra 123" },
          observations: "Coordinación y revisión final.",
        },
        "R1",
      );
      const text = await pdfText(bytes);
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      expect(pdf.getPageCount()).toBe(1);
      expect(pdf.getPage(0).getSize()).toEqual({
        width: 595.28,
        height: 841.89,
      });
      expect(text).toContain("PRESUPUESTO");
      expect(text).toContain(header.name);
      expect(text).toContain("COMITENTE: Comitente Peña");
      expect(text).toContain("OBRA: Obra Álvarez");
      expect(text).toContain("DIRECCIÓN: Dirección de obra 123");
      expect(text).toContain("FECHA: 30/9/2026");
      expect(text).toContain(`MONEDA: ${currency}`);
      expect(text).toContain(
        "RUBRO\nDESCRIPCION RUBRO / ITEM\nU\nCANT.\nSUBTOTAL\nITEM\nTOTAL\nRUBRO",
      );
      expect(text).toContain(
        "Partida sintética m² y m³\nm³\n2,5\n10.000.000,00",
      );
      expect(text).toContain(`TOTAL\n${total}`);
      expect(text.match(/10\.000\.000,00/g)).toHaveLength(3);
      expect(text).toContain(
        "EL PRESENTE PRESUPUESTO NO INCLUYE:\nNo incluye tareas ajenas a las partidas.",
      );
      expect(text).toContain(
        "NOTA\nPlazo de obra: Plazo a coordinar\nEntrega según alcance registrado.",
      );
      expect(text).toContain("Coordinación y revisión final.\nPágina 1 de 1");
      const forbidden =
        /3[.]?712[.]?345|287[.]?655|markup|laborUnitCost|directUnitCost|CUIT-PRIVADO|Domicilio privado|Precio unitario/i;
      expect(text).not.toMatch(forbidden);
      expect(
        pdf.context.trailerInfo.Info &&
          pdf.context.lookup(pdf.context.trailerInfo.Info)?.toString(),
      ).not.toMatch(forbidden);
      expect(pdf.getProducer()).toBe("CEO Construcciones · Plantilla 3");
      const images = pdf.context
        .enumerateIndirectObjects()
        .flatMap(([, object]) =>
          object instanceof PDFRawStream &&
          object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")
            ? [object]
            : [],
        );
      expect(images).toHaveLength(1);
      expect(images[0].dict.get(PDFName.of("Mask"))?.toString()).toBe(
        "[ 0 0 0 0 0 0 ]",
      );
      expect(pdf.catalog.has(PDFName.of("Names"))).toBe(false);
      expect(pdf.catalog.has(PDFName.of("AF"))).toBe(false);
      expect(pdf.catalog.has(PDFName.of("Metadata"))).toBe(false);
      await pdfEvidence(`v3-iva-${taxBasis.toLowerCase()}.pdf`, bytes);
    },
  );

  it("respeta identidades y orden de rubros y muestra partidas sin cotización sin cantidades ni importes", async () => {
    const { content, header } = pdfFixture();
    const prototype = content.lines[0];
    const calculation = calculateCommercial({
      ...content,
      lines: [
        {
          ...prototype,
          name: "Primera partida",
          quantity: "0.12345678",
          materials: [
            {
              materialId: "material-interno-7391",
              name: "Material interno 7391",
              unitId: "unit-interna",
              unit: "kg",
              coefficient: "0.98765432",
              unitPrice: "123.456789",
              sourcePriceId: "oferta-proveedor-7391",
            },
          ],
        },
        {
          ...prototype,
          key: "line-2",
          categoryId: "cat-2",
          category: prototype.category,
          name: "Segundo rubro",
        },
        {
          ...prototype,
          key: "line-3",
          name: "Segunda partida del primer rubro",
        },
        {
          ...prototype,
          key: "line-4",
          categoryId: "cat-3",
          category: "Terminación",
          name: "Terminación exterior",
        },
      ],
    });
    const bytes = await commercialPdf(
      calculation,
      {
        ...header,
        pdfTemplateVersion: 3,
        nonPricedLines: [
          {
            category: prototype.category,
            name: "Partida ambigua",
            status: "INCLUDED",
          },
          {
            category: "Terminación",
            name: "Sellado auxiliar",
            status: "INCLUDED",
          },
          {
            category: "Terminación",
            name: "Trabajo exterior",
            status: "EXCLUDED",
          },
          {
            category: "Sin rubro cotizado",
            name: "Replanteo",
            status: "EXCLUDED",
          },
        ],
      },
      "R1",
    );
    const text = await pdfText(bytes);
    expect(text).toMatch(
      /Primera partida[\s\S]+0,12345678[\s\S]+Segunda partida del primer rubro[\s\S]+Segundo rubro/,
    );
    expect(text).toContain(
      "Sellado auxiliar · Incluida en otra partida\nTrabajo exterior · No se cotiza\nPARTIDAS SIN IMPORTE INDEPENDIENTE",
    );
    expect(text).toContain(
      "Partida ambigua · Incluida en otra partida\nSin rubro cotizado · Replanteo · No se cotiza\nTOTAL",
    );
    expect(text).not.toMatch(
      /material interno 7391|oferta-proveedor-7391|0[,.]98765432|123[,.]456789|markup/i,
    );
    await pdfEvidence("v3-rubros-y-partidas.pdf", bytes);
  });

  it("pagina descripciones y notas completas con encabezados repetidos y un solo subtotal por partida", async () => {
    const { content, header } = pdfFixture(25);
    const description = [
      "Inicio de descripción",
      "Texto técnico de verificación con aislación en m². ".repeat(180),
      "Fin de descripción",
    ].join("\n");
    content.lines[0] = {
      ...content.lines[0],
      name: description,
      quantity: "0.12345678",
    };
    const observations = [
      "Inicio de observaciones",
      ...Array.from(
        { length: 80 },
        (_, i) => `Párrafo de revisión ${i + 1}: ñ, m² y m³.`,
      ),
      "Fin de observaciones",
    ].join("\n");
    const calculation = calculateCommercial(content);
    const bytes = await commercialPdf(
      calculation,
      {
        ...header,
        pdfTemplateVersion: 3,
        observations,
        exclusions: "",
        deadline: "",
      },
      "Vista previa",
    );
    const text = await pdfText(bytes);
    const pages = (await PDFDocument.load(bytes)).getPageCount();
    expect(pages).toBeGreaterThan(4);
    expect(text.match(/DESCRIPCION RUBRO \/ ITEM/g)!.length).toBeGreaterThan(2);
    expect(text.match(/^370,37$/gm)).toHaveLength(1);
    expect(text.match(/verificación/g)).toHaveLength(180);
    expect(text).toMatch(
      /Rubro 0[\s\S]+Inicio de descripción[\s\S]+Fin de descripción[\s\S]+Inicio de observaciones/,
    );
    for (const paragraph of observations.split("\n"))
      expect(text).toContain(paragraph);
    expect(text).toContain(`Página ${pages} de ${pages}`);
    expect(text).not.toMatch(
      /EL PRESENTE PRESUPUESTO NO INCLUYE|Plazo de obra/,
    );
    await pdfEvidence("v3-paginacion.pdf", bytes);
  });

  it("sigue rechazando versiones de plantilla desconocidas", async () => {
    const { calculation, header } = pdfFixture();
    await expect(
      commercialPdf(calculation, { ...header, pdfTemplateVersion: 4 }, "R1"),
    ).rejects.toThrow("Versión de presentación de PDF no soportada");
  });
});
