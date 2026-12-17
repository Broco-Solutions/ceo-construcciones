'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Card, DefList, SelectField, TextField } from '@/components/ui';
import { api, type Page, type Schemas } from '@/lib/api';
import { INVOICE_PDF_LIMITS, readInvoicePdf, type InvoicePdfResult } from '@/lib/invoice-pdf';
import { normalizeInvoiceTaxId, validInvoiceTaxId } from '@/lib/invoice-qr';
import { InvoiceForm, invoiceMoney, orderLabel, type InvoiceOrder, type InvoicePrefill } from './InvoiceForm';

type Supplier = Schemas['Supplier'];
type Invoice = Schemas['PurchaseInvoiceDetail'];
type InvoiceListItem = Schemas['PurchaseInvoiceListItem'];
type ParsedQr = InvoicePdfResult['invoices'][number];

type ReviewSource =
  | ({ kind: 'qr' } & ParsedQr)
  | { kind: 'text'; data: NonNullable<InvoicePdfResult['textPrefill']>['data']; issues: string[] }
  | { kind: 'manual'; issues: string[] };
type Review = {
  source: ReviewSource;
  prefill: InvoicePrefill;
  supplier?: Supplier;
  candidates: Invoice[];
  order?: InvoiceOrder;
  notices: string[];
};
type Item = {
  id: number;
  name: string;
  processing?: boolean;
  message?: string;
  reviews: Review[];
  orderReferences?: InvoicePdfResult['orderReferences'];
  saved?: Invoice;
};

async function catalogPages<T>(path: string, query: Record<string, string>, signal: AbortSignal) {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const response = await api.get<Page<T>>(path, { ...query, page, pageSize: 100 }, signal);
    rows.push(...response.data);
    if (rows.length >= response.pagination.total) return rows;
    if (!response.data.length) throw new Error('Listado incompleto.');
  }
}

async function prepareReview(source: ReviewSource, order: InvoiceOrder | undefined, orderSupplier: Supplier | undefined, signal: AbortSignal): Promise<Review> {
  const data = source.kind === 'manual' ? {} : source.data;
  const { issuerTaxId, number, documentType } = data;
  const review: Review = { source, prefill: { ...data }, order: source.kind === 'text' && !issuerTaxId ? undefined : order,
    candidates: [], notices: [...source.issues] };
  if (!issuerTaxId) return review;

  const matches = (await catalogPages<Supplier>('/suppliers', { search: issuerTaxId }, signal))
    .filter((supplier) => normalizeInvoiceTaxId(supplier.taxId) === issuerTaxId);
  const orderTaxId = normalizeInvoiceTaxId(orderSupplier?.taxId);
  if (order?.supplierId && !orderSupplier) review.order = undefined;
  if (order && orderTaxId !== issuerTaxId && validInvoiceTaxId(orderTaxId)) {
    review.order = undefined;
    const origin = source.kind === 'qr' ? 'del QR' : 'del texto del PDF';
    review.notices.push(`El CUIT ${origin} no corresponde a ${orderLabel(order)}. Esa orden no se preseleccionó.`);
  }
  if (matches.length === 1) {
    review.supplier = matches[0];
    review.prefill.supplierId = matches[0].id;
    if (review.order?.supplierId && review.order.supplierId !== matches[0].id) {
      review.order = undefined;
      review.notices.push('La OC de origen tiene otro proveedor. Verificá el proveedor antes de asociar órdenes.');
    }
  } else {
    if (source.kind === 'text') review.order = undefined;
    review.notices.push(matches.length ? 'Varios proveedores coinciden por CUIT. Elegí el correcto.' : 'Elegí el proveedor y confirmá el CUIT.');
  }

  if (number) {
    const suppliers = new Set(matches.map(({ id }) => id));
    if (review.order?.supplierId) suppliers.add(review.order.supplierId);
    const lists = await Promise.all([
      catalogPages<InvoiceListItem>('/purchase-invoices', { issuerTaxId, number }, signal),
      ...Array.from(suppliers, (supplierId) => catalogPages<InvoiceListItem>('/purchase-invoices', { supplierId, number }, signal)),
    ]);
    const ids = new Set(lists.flat().map(({ id }) => id));
    for (const id of ids) {
      const { data } = await api.get<{ data: Invoice }>(`/purchase-invoices/${encodeURIComponent(id)}`, undefined, signal);
      if (!documentType || !data.documentType || data.documentType === documentType) review.candidates.push(data);
    }
  }
  return review;
}

export function InvoicePdfImport({ order, onClose, onSaved }: {
  order?: InvoiceOrder;
  onClose: () => void;
  onSaved: (invoice: Invoice) => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [active, setActive] = useState<number>();
  const [choice, setChoice] = useState('');
  const [manualTypeConfirmed, setManualTypeConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const nextId = useRef(0);
  const operation = useRef<AbortController | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (active !== undefined) reviewHeading.current?.focus();
  }, [active]);

  function update(id: number, fields: Partial<Item>) {
    setItems((current) => current.map((item) => item.id === id ? { ...item, ...fields } : item));
  }

  async function selectFiles(files: File[]) {
    if (!files.length || operation.current || active !== undefined) return;
    if (files.length > INVOICE_PDF_LIMITS.files) {
      setError('Seleccioná hasta 30 archivos por vez.');
      return;
    }
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    const batch = files.map((file) => ({ id: nextId.current++, name: file.name, reviews: [], processing: true }));
    setError('');
    setBusy(true);
    setItems((current) => [...current, ...batch]);

    try {
      let orderSupplier: Supplier | undefined;
      if (order?.supplierId) {
        try {
          const response = await api.get<{ data: Supplier }>(`/suppliers/${encodeURIComponent(order.supplierId)}`, undefined, signal);
          orderSupplier = response.data;
        } catch {
          signal.throwIfAborted();
        }
      }
      for (const [index, item] of batch.entries()) {
        signal.throwIfAborted();
        const file = files[index];
        const result = await readInvoicePdf(file, signal);
        const reviews: Review[] = [];
        const sources: ReviewSource[] = result.invoices.map((qr) => ({ kind: 'qr', ...qr }));
        if (!sources.length) {
          const text = result.textPrefill;
          sources.push(text && Object.keys(text.data).length ? { kind: 'text', ...text } :
            { kind: 'manual', issues: text?.issues ?? [] });
        }
        for (const source of sources) {
          try {
            reviews.push(await prepareReview(source, order, orderSupplier, signal));
          } catch {
            signal.throwIfAborted();
            reviews.push({ source, prefill: source.kind === 'manual' ? {} : source.data, candidates: [], notices: [
              ...source.issues, 'No se pudieron verificar el proveedor y las coincidencias. Revisá antes de confirmar.',
            ] });
          }
        }
        update(item.id, { reviews, orderReferences: result.orderReferences, message: result.message, processing: false });
      }
    } catch (failure) {
      if (!signal.aborted) {
        setItems((rows) => rows.filter((item) => !item.processing));
        setError('No se pudo terminar la lectura. Volvé a seleccionar los archivos pendientes.');
      }
    } finally {
      files.length = 0;
      if (operation.current === controller) {
        operation.current = null;
        setBusy(false);
      }
    }
  }

  const current = items.find((item) => item.id === active);
  const review = choice ? current?.reviews[Number(choice)] : undefined;
  const needsManualType = review?.source.kind === 'qr' && review.source.manualType;
  const saved = items.flatMap((item) => item.saved ? [item.saved] : []);
  function openReview(item?: Item) {
    setActive(item?.id);
    setChoice(item?.reviews.length === 1 ? '0' : '');
    setManualTypeConfirmed(false);
  }

  function finishReview(item: Item, invoice: Invoice) {
    update(item.id, { saved: invoice });
    onSaved(invoice);
    const index = items.indexOf(item);
    const next = [...items.slice(index + 1), ...items.slice(0, index)].find((entry) => {
      const source = entry.reviews[0]?.source;
      return !entry.saved && !entry.processing && entry.reviews.length === 1 &&
        (source?.kind === 'text' || (source?.kind === 'qr' && !source.manualType));
    });
    openReview(next);
  }

  function candidates(value?: Review) {
    if (!value || value.source.kind === 'manual') return [];
    const data = value.source.data;
    const sameInvoice = saved.filter((invoice) => invoice.number === data.number && invoice.issuerTaxId === data.issuerTaxId &&
      (!invoice.documentType || !data.documentType || invoice.documentType === data.documentType));
    return [...new Map([...value.candidates, ...sameInvoice].map((invoice) => [invoice.id, invoice])).values()];
  }

  return (
    <Card title="Cargar PDF de facturas" actions={<Button variant="ghost" disabled={!!current}
      onClick={() => { operation.current?.abort(); onClose(); }}>Cerrar carga PDF</Button>}>
      <div className="stack">
        <div className="stack" role="group" aria-label="Zona de carga PDF"
          style={{ border: `2px dashed ${dragging ? 'currentColor' : 'var(--line)'}`, borderRadius: 8, padding: 12 }}
          onDragOver={(event) => {
            event.preventDefault();
            const canDrop = !busy && !current && event.dataTransfer.types.includes('Files');
            event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none';
            setDragging(canDrop);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void selectFiles(Array.from(event.dataTransfer.files));
          }}>
          <p>Arrastrá tus facturas PDF aquí o seleccioná los archivos.</p>
          <TextField label="Seleccionar facturas PDF" type="file" accept="application/pdf,.pdf" multiple disabled={busy || !!current}
            hint="Hasta 30 archivos de 20 MB. Se revisan hasta 20 páginas por archivo en este dispositivo."
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = '';
              void selectFiles(files);
            }} />
        </div>
        {error && <p role="alert">{error}</p>}
        {busy && <Button variant="sec" onClick={() => {
          operation.current?.abort();
          setItems((rows) => rows.filter((item) => !item.processing));
        }}>Cancelar procesamiento</Button>}
        {items.length > 0 && <p role="status">Facturas procesadas: {saved.length} de {items.length}</p>}
        {saved.length > 0 && saved.length === items.length && <DefList items={[
          ['Facturas registradas', saved.map(({ number }) => number).join(', ')],
        ]} />}
        <div className="stack" aria-live="polite">
          {items.map((item) => {
            const value = item.reviews.length === 1 ? item.reviews[0] : undefined;
            const { number, amount, currency } = item.saved ?? value?.prefill ?? {};
            const fiscalCurrency = value?.source.kind === 'qr' ? value.source.fiscalCurrency : undefined;
            const supplier = item.saved?.supplierName ?? value?.supplier?.name;
            const status = item.saved ? 'Registrada' : item.processing ? 'Procesando' : candidates(value).length ? 'Posible duplicado' :
              !value || !value.supplier || value.notices.length || item.message ? 'Requiere completar datos' : 'Lista para revisar';
            return <Card key={item.id}>
              <strong style={{ overflowWrap: 'anywhere' }}>{item.name}</strong>
              <DefList items={[
                ['Resultado de lectura', status],
                ['Proveedor', supplier ?? 'A confirmar'],
                ['Número de factura', number ?? 'Sin confirmar'],
                ['Importe total', currency ? invoiceMoney(amount ?? null, currency) : [amount, fiscalCurrency].filter(Boolean).join(' ') || 'Sin confirmar'],
              ]} />
              {item.message && <p>{item.message}</p>}
              {!item.processing && !item.saved && <div className="row" style={{ flexWrap: 'wrap' }}>
                <Button variant="sec" aria-label={`Revisar ${item.name}`} disabled={busy || !!current}
                  onClick={() => openReview(item)}>Revisar</Button>
                <Button variant="ghost" aria-label={`Quitar ${item.name}`} disabled={current?.id === item.id}
                  onClick={() => setItems((rows) => rows.filter(({ id }) => id !== item.id))}>Quitar</Button>
              </div>}
            </Card>;
          })}
        </div>
        {current && <div className="stack">
          <h3 ref={reviewHeading} tabIndex={-1} style={{ overflowWrap: 'anywhere' }}>Revisión de {current.name}</h3>
          {!!current.orderReferences?.length && <section aria-label="OC encontradas en el PDF">
            <h4>OC encontradas en el PDF</h4>
            <ul>
              {current.orderReferences.map(({ number, sources }) => <li key={number}>
                OC-{number} · {sources.map((source) => source === 'filename' ? 'Nombre del archivo' : 'Texto del PDF').join(' y ')}
              </li>)}
            </ul>
          </section>}
          {current.reviews.length > 1 && <SelectField label="Comprobante para revisar" value={choice} placeholder="Elegí un comprobante"
            options={current.reviews.map(({ prefill }, index) => ({ value: String(index),
              label: [prefill.number ?? `Comprobante ${index + 1}`, prefill.issuerTaxId, prefill.documentType].filter(Boolean).join(' · ') }))}
            onChange={(event) => { setChoice(event.target.value); setManualTypeConfirmed(false); }} />}
          {review?.source.kind === 'text' && <p>Datos sugeridos desde el texto del PDF. Verificá antes de registrar.</p>}
          {review?.notices.map((notice) => <p key={notice}>{notice}</p>)}
          {candidates(review).length > 0 && <p>Posible duplicado. Elegí una factura existente para consultar sus datos o vincular órdenes.</p>}
          {needsManualType && !manualTypeConfirmed && <Button variant="sec"
            onClick={() => setManualTypeConfirmed(true)}>Revisar manualmente el tipo de comprobante</Button>}
          {review && (!needsManualType || manualTypeConfirmed) ? (
            <InvoiceForm key={`${current.id}:${choice}`} prefill={review.prefill} candidates={candidates(review)}
              orderReferences={current.orderReferences}
              order={review.order} initialOrderType={order?.orderType}
              onCancel={() => openReview()} onSaved={(invoice) => finishReview(current, invoice)} />
          ) : <Button variant="ghost" onClick={() => openReview()}>Cancelar revisión</Button>}
        </div>}
      </div>
    </Card>
  );
}
