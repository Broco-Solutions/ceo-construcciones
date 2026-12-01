import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  PDFDocument,
  PDFName,
  PDFStream,
  StandardFonts,
  grayscale,
  type PDFFont,
} from "pdf-lib";
import type { calculateCommercial } from "./commercial-domain";
import type { PublicHeader } from "./commercial-pdf-v1";
import { pdfDecimal, pdfMoney } from "./pdf-layout-v2";

const A4: [number, number] = [595.28, 841.89];
const LEFT = 17;
const RIGHT = A4[0] - LEFT;
const WIDTH = RIGHT - LEFT;
const TOP = 776;
const BOTTOM = 42;
const PADDING = 4;
const LEADING = 10;
const BLACK = grayscale(0);
const COLUMNS = [39, WIDTH - 39 - 24 - 64 - 79 - 88, 24, 64, 79, 88];

type Cell = {
  text: string;
  span?: number;
  align?: "center" | "right";
  fit?: boolean;
};

export async function commercialPdfV3(
  calculation: ReturnType<typeof calculateCommercial>,
  header: PublicHeader,
  revision: string,
) {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await pdf.embedPng(
    await readFile(
      resolve(process.cwd(), "data/pdf-v3/ceo-logo-horizontal.png"),
    ),
  );
  // The supplied extraction has opaque black around the blue logo. Mask
  // those pixels in the PDF so the source PNG stays byte-for-byte intact.
  await logo.embed();
  pdf.context
    .lookup(logo.ref, PDFStream)
    .dict.set(PDFName.of("Mask"), pdf.context.obj([0, 0, 0, 0, 0, 0]));
  pdf.setTitle("Presupuesto — CEO Construcciones");
  pdf.setAuthor("CEO Construcciones");
  pdf.setProducer("CEO Construcciones · Plantilla 3");
  const issued = new Date(header.issuedAt);
  pdf.setCreationDate(issued);
  pdf.setModificationDate(issued);

  let page = pageWithHeader();
  let y = TOP;
  let hasTableHeading = false;

  function encodable(value: string) {
    return [
      ...value
        .normalize("NFC")
        .replace(/\t/g, "    ")
        .replace(/[\u0000-\u001f]/g, " "),
    ]
      .map((character) => {
        try {
          regular.encodeText(character);
          return character;
        } catch {
          return character === "−" || character === "→" ? "-" : "?";
        }
      })
      .join("");
  }

  function wrap(value: string, width: number, size: number, font: PDFFont) {
    return value.split(/\r\n?|\n/).flatMap((paragraph) => {
      const lines: string[] = [];
      let line = "";
      for (const word of encodable(paragraph).match(/\s+|\S+/g) ?? []) {
        if (line && font.widthOfTextAtSize(line + word, size) > width) {
          lines.push(line.trimEnd());
          line = "";
          if (!word.trim()) continue;
        }
        for (const character of word) {
          if (line && font.widthOfTextAtSize(line + character, size) > width) {
            lines.push(line);
            line = "";
          }
          line += character;
        }
      }
      lines.push(line);
      return lines;
    });
  }

  function draw(
    value: string,
    x: number,
    baseline: number,
    size: number,
    font: PDFFont,
  ) {
    if (value.trim())
      page.drawText(value, { x, y: baseline, size, font, color: BLACK });
  }

  function pageWithHeader() {
    const output = pdf.addPage(A4);
    output.drawImage(logo, {
      x: LEFT - 3,
      y: 799,
      ...logo.scaleToFit(165, 33),
    });
    output.drawText("PRESUPUESTO", { x: LEFT, y: 789, size: 10, font: bold });
    output.drawText(revision, {
      x: RIGHT - regular.widthOfTextAtSize(revision, 8),
      y: 789,
      size: 8,
      font: regular,
    });
    return output;
  }

  function newPage() {
    page = pageWithHeader();
    y = TOP;
    hasTableHeading = false;
  }

  function space(height: number) {
    if (y - height < BOTTOM) newPage();
  }

  function paragraph(value: string, x = LEFT, font = regular) {
    for (const line of wrap(value, RIGHT - x, 8.5, font)) {
      space(12);
      draw(line, x, y - 9, 8.5, font);
      y -= 12;
    }
  }

  function row(cells: Cell[], kind: "heading" | "group" | "item") {
    const font = kind === "item" ? regular : bold;
    const size = kind === "item" ? 7.5 : 8;
    let column = 0;
    let x = LEFT;
    const layout = cells.map((cell) => {
      const next = column + (cell.span ?? 1);
      const width = COLUMNS.slice(column, next).reduce((sum, w) => sum + w, 0);
      const available = width - 2 * PADDING;
      const value = cell.fit ? encodable(cell.text) : cell.text;
      const measuredWidth = cell.fit ? font.widthOfTextAtSize(value, size) : 0;
      const fontSize =
        measuredWidth > available ? (size * available) / measuredWidth : size;
      const lines =
        cell.fit && value ? [value] : wrap(value, available, fontSize, font);
      const result = { x, width, lines, align: cell.align, size: fontSize };
      column = next;
      x += width;
      return result;
    });
    const count = Math.max(...layout.map((cell) => cell.lines.length));
    const padding = kind === "heading" ? 7 : 2.5;
    const borderWidth = kind === "item" ? 0.45 : 0.85;
    const height = (length: number) => length * LEADING + 2 * padding;
    return {
      count,
      height,
      draw(offset: number, length: number) {
        const h = height(length);
        for (const cell of layout) {
          page.drawRectangle({
            x: cell.x,
            y: y - h,
            width: cell.width,
            height: h,
            borderWidth,
            borderColor: BLACK,
            color: kind === "group" ? grayscale(0.94) : undefined,
          });
          cell.lines.slice(offset, offset + length).forEach((line, index) => {
            const textWidth = font.widthOfTextAtSize(line, cell.size);
            const inset =
              cell.align === "right"
                ? cell.width - PADDING - textWidth
                : cell.align === "center"
                  ? (cell.width - textWidth) / 2
                  : PADDING;
            draw(
              line,
              cell.x + inset,
              y - padding - 8 - index * LEADING,
              cell.size,
              font,
            );
          });
        }
        y -= h;
      },
    };
  }

  const heading = row(
    [
      "RUBRO",
      "DESCRIPCION RUBRO / ITEM",
      "U",
      "CANT.",
      "SUBTOTAL\nITEM",
      "TOTAL\nRUBRO",
    ].map((text) => ({ text, align: "center" })),
    "heading",
  );
  const headingHeight = heading.height(heading.count);

  function tableSpace(height: number) {
    space(height + (hasTableHeading ? 0 : headingHeight));
    if (!hasTableHeading) {
      heading.draw(0, heading.count);
      hasTableHeading = true;
    }
  }

  function drawRow(entry: ReturnType<typeof row>, reserve = 0) {
    for (let offset = 0; offset < entry.count; ) {
      tableSpace(entry.height(1) + reserve);
      const capacity =
        1 + Math.floor((y - BOTTOM - reserve - entry.height(1)) / LEADING);
      const length = Math.min(entry.count - offset, capacity);
      entry.draw(offset, length);
      offset += length;
    }
  }

  function textBlock(label: string, content: string) {
    if (!content.trim()) return;
    space(35);
    y -= 9;
    paragraph(label, LEFT + COLUMNS[0], bold);
    paragraph(content, LEFT + COLUMNS[0]);
  }

  paragraph(header.name);
  if (header.client.name) paragraph(`COMITENTE: ${header.client.name}`);
  if (header.work.name) paragraph(`OBRA: ${header.work.name}`);
  if (header.work.address) paragraph(`DIRECCIÓN: ${header.work.address}`);
  paragraph(
    `FECHA: ${issued.toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}`,
  );
  paragraph(`MONEDA: ${calculation.currency}`);
  y -= 7;

  const linesByCategory = new Map<string, typeof calculation.lines>();
  const idsByName = new Map<string, Set<string>>();
  for (const { categoryId, name } of calculation.categories) {
    const ids = idsByName.get(name) ?? new Set<string>();
    ids.add(categoryId);
    idsByName.set(name, ids);
  }
  for (const line of calculation.lines) {
    const lines = linesByCategory.get(line.categoryId) ?? [];
    lines.push(line);
    linesByCategory.set(line.categoryId, lines);
    const ids = idsByName.get(line.category) ?? new Set<string>();
    ids.add(line.categoryId);
    idsByName.set(line.category, ids);
  }
  const nonPricedByCategory = new Map<string, string[]>();
  const ungrouped: string[] = [];
  for (const line of header.nonPricedLines ?? []) {
    const status =
      line.status === "INCLUDED" ? "Incluida en otra partida" : "No se cotiza";
    const label = `${line.name} · ${status}`;
    const ids = idsByName.get(line.category);
    if (ids?.size === 1) {
      const [categoryId] = ids;
      const items = nonPricedByCategory.get(categoryId) ?? [];
      items.push(label);
      nonPricedByCategory.set(categoryId, items);
    } else {
      ungrouped.push(line.category ? `${line.category} · ${label}` : label);
    }
  }

  calculation.categories.forEach((category, index) => {
    const group = row(
      [
        { text: String(index + 1), align: "center" },
        { text: category.name, span: 4 },
        { text: pdfMoney(category.sellingAmount), align: "right", fit: true },
      ],
      "group",
    );
    const items = (linesByCategory.get(category.categoryId) ?? []).map((line) =>
      row(
        [
          { text: "" },
          { text: line.name },
          { text: line.unit, align: "center" },
          { text: pdfDecimal(line.quantity), align: "right", fit: true },
          { text: pdfMoney(line.sellingAmount), align: "right", fit: true },
          { text: "" },
        ],
        "item",
      ),
    );
    for (const name of nonPricedByCategory.get(category.categoryId) ?? []) {
      items.push(
        row([{ text: "" }, { text: name }, { text: "", span: 4 }], "item"),
      );
    }

    const first = items[0];
    const continuationCapacity = TOP - BOTTOM - headingHeight;
    // Reserve the first item with its heading, even when the item spans pages.
    const minimum = first?.height(1) ?? 0;
    const completePair =
      group.height(group.count) + (first?.height(first.count) ?? 0);
    const reserve =
      completePair <= continuationCapacity
        ? (first?.height(first.count) ?? 0)
        : minimum;
    tableSpace(
      Math.min(group.height(group.count) + reserve, continuationCapacity),
    );
    drawRow(group, reserve);
    for (const [itemIndex, item] of items.entries()) {
      const fullHeight = item.height(item.count);
      if (itemIndex > 0 && fullHeight <= continuationCapacity)
        tableSpace(fullHeight);
      drawRow(item);
    }
  });

  textBlock("PARTIDAS SIN IMPORTE INDEPENDIENTE", ungrouped.join("\n"));
  const currency = calculation.currency === "ARS" ? "$" : calculation.currency;
  const tax =
    calculation.taxBasis === "EXCLUDED"
      ? "+ IVA"
      : calculation.taxBasis === "INCLUDED"
        ? "IVA incluido"
        : "Tratamiento de IVA no especificado";
  const total = `${currency} ${pdfMoney(calculation.commercialTotal)} ${tax}`;
  const totalWidth = bold.widthOfTextAtSize(total, 10);
  const totalBox = Math.max(210, totalWidth + 54);
  space(26);
  page.drawRectangle({
    x: RIGHT - totalBox,
    y: y - 22,
    width: totalBox,
    height: 22,
    borderWidth: 0.85,
    borderColor: BLACK,
  });
  draw("TOTAL", RIGHT - totalBox + 6, y - 14, 9, bold);
  draw(total, RIGHT - totalWidth - 6, y - 14, 10, bold);
  y -= 24;

  textBlock("EL PRESENTE PRESUPUESTO NO INCLUYE:", header.exclusions);
  textBlock(
    "NOTA",
    [
      header.deadline.trim() ? `Plazo de obra: ${header.deadline}` : "",
      header.conditions,
      header.observations,
    ]
      .filter((value) => value.trim())
      .join("\n"),
  );

  const pages = pdf.getPages();
  pages.forEach((outputPage, index) => {
    const label = `Página ${index + 1} de ${pages.length}`;
    outputPage.drawText(label, {
      x: RIGHT - regular.widthOfTextAtSize(label, 7.5),
      y: 23,
      size: 7.5,
      font: regular,
      color: BLACK,
    });
  });
  return pdf.save({ useObjectStreams: false });
}
