'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card, DefList, Empty, ErrorBox, Loading, PagerBar, SelectField, TextField } from '@/components/ui';
import { api, type Page, type Schemas } from '@/lib/api';
import { compareDecimal, decimalToInput, formatDate, formatDateTime, formatMoney, parseDecimalInput } from '@/lib/format';
import { useApi, useMutation, usePaged } from '@/lib/hooks';
import type { InvoiceOrderReference } from '@/lib/invoice-pdf';
import { normalizeInvoiceTaxId, validInvoiceTaxId } from '@/lib/invoice-qr';

type Invoice = Schemas['PurchaseInvoiceDetail'];
type InvoiceInput = Schemas['PurchaseInvoiceInput'];
type InvoiceUpdate = Schemas['PurchaseInvoiceUpdateInput'];
type OrderLink = Schemas['PurchaseInvoiceOrderLink'];
export type InvoiceOrder = Omit<OrderLink, 'allocatedAmount'> & { supplierId: string | null; supplierName: string };
export type InvoicePrefill = {
  supplierId?: string;
  number?: string;
  amount?: string;
  currency?: string;
  documentType?: number;
  issuerTaxId?: string;
  issuedAt?: string;
};

type DraftLink = Omit<OrderLink, 'allocatedAmount'> & { allocation: string };
const origin = { OPERATIONAL: 'Operativa', HISTORICAL: 'Histórica' } as const;
const orderKey = (order: Pick<OrderLink, 'orderType' | 'orderId'>) => `${order.orderType}:${order.orderId}`;
export const orderLabel = (order: Pick<OrderLink, 'orderType' | 'orderNumber'>) =>
  `OC-${order.orderNumber} · ${origin[order.orderType]}`;
export const invoiceMoney = (amount: string | null, currency: string | null) =>
  amount === null ? 'No informado' : currency ? formatMoney(amount, currency) : `${formatMoney(amount)} · Moneda no informada`;

export function InvoiceForm({ order, invoice, prefill, candidates, initialOrderType, orderReferences, onCancel, onSaved }: {
  order?: InvoiceOrder;
  invoice?: Invoice;
  prefill?: InvoicePrefill;
  candidates?: Schemas['PurchaseInvoiceListItem'][];
  initialOrderType?: OrderLink['orderType'];
  orderReferences?: InvoiceOrderReference[];
  onCancel: () => void;
  onSaved: (invoice: Invoice) => void;
}) {
  const [mode, setMode] = useState<'NEW' | 'EXISTING'>(candidates?.length ? 'EXISTING' : 'NEW');
  const [selected, setSelected] = useState('');
  const [number, setNumber] = useState(prefill?.number ?? '');
  const [search, setSearch] = useState('');
  const [review, setReview] = useState<{ issuerTaxId?: string; candidates?: Invoice[] }>();
  const [lookingForMatches, setLookingForMatches] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const suggested = review?.candidates ?? (!search && !review ? candidates : undefined);
  const matches = usePaged<Schemas['PurchaseInvoiceListItem']>(mode === 'EXISTING' && !selected && !suggested?.length && !lookingForMatches ? '/purchase-invoices' : null, {
    supplierId: review?.issuerTaxId ? undefined : order?.supplierId,
    number: search || undefined,
    issuerTaxId: review?.issuerTaxId,
  }, 10);
  const existing = useApi<{ data: Invoice }>(selected ? `/purchase-invoices/${encodeURIComponent(selected)}` : null);

  async function showMatches({ number, issuerTaxId, ids }: { number: string; issuerTaxId?: string; ids?: string[] }) {
    setNumber(number);
    setSearch(number);
    setMode('EXISTING');
    setReview({ issuerTaxId });
    if (!ids?.length) return;
    setLookingForMatches(true);
    try {
      const records = await Promise.allSettled(ids.map((id) =>
        api.get<{ data: Invoice }>(`/purchase-invoices/${encodeURIComponent(id)}`)));
      const confirmed = records.flatMap((record) => record.status === 'fulfilled' ? [record.value.data] : []);
      if (confirmed.length) setReview({ issuerTaxId, candidates: confirmed });
    } finally {
      setLookingForMatches(false);
    }
  }

  return (
    <Card title={invoice ? 'Corregir factura' : prefill ? 'Revisar factura PDF' : 'Agregar factura'}>
      {!invoice && (
        <SelectField label="Acción" value={mode} disabled={lookingForMatches} onChange={(event) => {
          setMode(event.target.value === 'EXISTING' ? 'EXISTING' : 'NEW');
          setSelected('');
          setCorrecting(false);
        }} options={[{ value: 'NEW', label: 'Registrar una factura nueva' }, { value: 'EXISTING', label: 'Vincular una factura existente' }]} />
      )}
      {mode === 'NEW' || invoice ? (
        <InvoiceEditor key={invoice?.id} order={order} invoice={invoice} prefill={prefill} initialOrderType={initialOrderType}
          orderReferences={orderReferences}
          numberPreset={number} onCancel={onCancel} onSaved={onSaved}
          onReview={(value) => { void showMatches(value); }} />
      ) : selected ? (
        existing.error ? <ErrorBox error={existing.error} onRetry={existing.reload} /> :
          existing.loading || existing.data?.data.id !== selected ? <Loading /> :
            <>
              <InvoiceEditor key={`${selected}:${correcting}`} order={order} invoice={existing.data.data}
                orderReferences={orderReferences}
                prefill={prefill} initialOrderType={initialOrderType} linkOnly={!correcting}
                onCancel={() => { setSelected(''); setCorrecting(false); }} onSaved={onSaved} />
              {prefill && !correcting && <Button variant="sec" onClick={() => setCorrecting(true)}>Corregir datos de la factura existente</Button>}
            </>
      ) : (
        <div className="stack">
          <form className="filters" onSubmit={(event) => { event.preventDefault(); setReview(undefined); setSearch(number.trim()); }}>
            <TextField label="Número de factura existente" disabled={lookingForMatches} value={number} maxLength={500} onChange={(event) => setNumber(event.target.value)} />
            <Button type="submit" variant="sec" disabled={lookingForMatches}>Buscar factura</Button>
          </form>
          {lookingForMatches || (!suggested && (matches.loading || (!matches.data && !matches.error))) ? <Loading /> : !suggested && matches.error ?
            <ErrorBox error={matches.error} onRetry={matches.reload} /> : (
              <>
                {!(suggested ?? matches.rows).length && <Empty title="Sin facturas que coincidan" />}
                {(suggested ?? matches.rows).map((match) => (
                  <div key={match.id} className="row" style={{ flexWrap: 'wrap', justifyContent: 'space-between' }}>
                    <div>
                      <strong>{match.number} · {match.supplierName}</strong>
                      <div className="small">{invoiceMoney(match.amount, match.currency)} · {match.links.map(orderLabel).join(', ') || 'Sin OC'}</div>
                    </div>
                    <Button variant="sec" onClick={() => setSelected(match.id)}>Elegir factura {match.number}</Button>
                  </div>
                ))}
                {!suggested && <PagerBar pagination={matches.pagination} page={matches.page} setPage={matches.setPage} />}
              </>
            )}
          <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
        </div>
      )}
    </Card>
  );
}

function InvoiceEditor({ order, invoice, prefill, initialOrderType, orderReferences, numberPreset = '', linkOnly = false, onCancel, onSaved, onReview }: {
  order?: InvoiceOrder;
  invoice?: Invoice;
  prefill?: InvoicePrefill;
  initialOrderType?: OrderLink['orderType'];
  orderReferences?: InvoiceOrderReference[];
  numberPreset?: string;
  linkOnly?: boolean;
  onCancel: () => void;
  onSaved: (invoice: Invoice) => void;
  onReview?: (match: { number: string; issuerTaxId?: string; ids?: string[] }) => void;
}) {
  const lockedSupplier = (prefill ? undefined : order?.supplierId) ?? (linkOnly ? invoice?.supplierId : null);
  const [supplierId, setSupplierId] = useState(invoice?.supplierId ?? (!invoice || linkOnly ? prefill?.supplierId : undefined) ?? (prefill ? undefined : order?.supplierId) ?? '');
  const [number, setNumber] = useState(invoice?.number ?? (numberPreset || prefill?.number || ''));
  const [amount, setAmount] = useState(decimalToInput(invoice ? invoice.amount : prefill?.amount));
  const [currency, setCurrency] = useState((invoice ? invoice.currency : prefill?.currency) ?? '');
  const [documentType, setDocumentType] = useState((invoice ? invoice.documentType : prefill?.documentType)?.toString() ?? '');
  const [issuerTaxId, setIssuerTaxId] = useState((invoice ? invoice.issuerTaxId : prefill?.issuerTaxId) ?? '');
  const [issuedAt, setIssuedAt] = useState((invoice ? invoice.issuedAt : prefill?.issuedAt) ?? '');
  const [links, setLinks] = useState<DraftLink[]>(() => {
    const current = (invoice?.links ?? []).map(({ allocatedAmount, ...link }) => ({ ...link, allocation: decimalToInput(allocatedAmount) }));
    if (order && (!prefill || (order.supplierId && (!supplierId || supplierId === order.supplierId))) &&
      !current.some((link) => orderKey(order) === orderKey(link))) current.push({ ...order, allocation: '' });
    return current;
  });
  const [formError, setFormError] = useState('');
  const [supplierChanged, setSupplierChanged] = useState(false);
  const [discardedSuggestions, setDiscardedSuggestions] = useState(false);
  const mutation = useMutation((key, body: InvoiceInput | InvoiceUpdate) => invoice
    ? api.put<{ data: Invoice }>(`/purchase-invoices/${encodeURIComponent(invoice.id)}`, body, { idempotencyKey: key })
    : api.post<{ data: Invoice }>('/purchase-invoices', body, { idempotencyKey: key }));
  const parsedAmount = parseDecimalInput(amount);
  const canReuseUnknownCurrency = !!(invoice?.amount && invoice.currency === null && parsedAmount !== null && compareDecimal(parsedAmount, invoice.amount) === 0);
  const proposedAllocation = !invoice && links.length === 1 && parsedAmount !== null && !links[0].allocation;
  const originalLinks = new Set(invoice?.links.map(orderKey));
  const mismatched = !!supplierId && links.some((link) =>
    (originalLinks.has(orderKey(link)) && invoice?.supplierId && invoice.supplierId !== supplierId) ||
    (order && orderKey(link) === orderKey(order) && order.supplierId && order.supplierId !== supplierId));
  function changeSupplier(next: string) {
    if (next === supplierId) return;
    const compatible = links.filter((link) => originalLinks.has(orderKey(link)) ||
      (order && orderKey(link) === orderKey(order) && order.supplierId && order.supplierId === next));
    setSupplierChanged(compatible.length < links.length);
    setLinks(compatible);
    setSupplierId(next);
    setFormError('');
  }

  function removeLink(key: string) {
    setLinks((current) => current.filter((link) => orderKey(link) !== key));
  }

  function addLinks(orders: OrderChoiceLink[]) {
    setLinks((current) => {
      const additions = new Map(orders.map((link) => [orderKey(link), link]));
      for (const link of current) additions.delete(orderKey(link));
      return [...current, ...Array.from(additions.values(), (link) => ({ ...link, allocation: '' }))];
    });
  }

  function setAllocation(key: string, allocation: string) {
    setLinks((current) => current.map((link) => orderKey(link) === key ? { ...link, allocation } : link));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    if (!invoice && prefill && (prefill.issuerTaxId || issuerTaxId.trim()) && !validInvoiceTaxId(normalizeInvoiceTaxId(issuerTaxId))) {
      setFormError('Confirmá un CUIT de emisor válido.');
      return;
    }
    const total = parsedAmount;
    const associations = links.map(({ orderId, orderType, allocation }) => ({ orderId, orderType, allocatedAmount: parseDecimalInput(allocation) }));
    if (!supplierId || mismatched) {
      setFormError('Confirmá un proveedor que corresponda a las órdenes vinculadas.');
      return;
    }
    if ((!linkOnly && amount.trim() && (total === null || total.startsWith('-'))) ||
      links.some(({ allocation }, index) => allocation.trim() && (associations[index].allocatedAmount === null || associations[index].allocatedAmount!.startsWith('-')))) {
      setFormError('Ingresá importes no negativos con hasta 8 decimales.');
      return;
    }
    const changedAllocation = associations.some((link) => {
      const before = invoice?.links.find((old) => orderKey(old) === orderKey(link))?.allocatedAmount;
      return link.allocatedAmount !== null && (!before || compareDecimal(link.allocatedAmount, before) !== 0);
    });
    if (!currency.trim() && ((!linkOnly && total !== null && !canReuseUnknownCurrency) || changedAllocation)) {
      setFormError('Confirmá la moneda del importe informado.');
      return;
    }
    const input: InvoiceInput = {
      number: number.trim(), supplierId, amount: total, currency: currency.trim().toUpperCase() || null,
      documentType: documentType ? Number(documentType) : null, issuerTaxId: issuerTaxId.trim() || null,
      issuedAt: issuedAt || null, links: associations,
    };
    const result = await mutation.run(invoice
      ? linkOnly
        ? { changedAt: invoice.changedAt, links: associations, ...(invoice.supplierId ? {} : { supplierId }) }
        : { ...input, changedAt: invoice.changedAt }
      : input);
    if (result) onSaved(result.data);
  }

  return (
    <form className="stack" onSubmit={submit}>
      {mismatched && <p role="alert">Revisá las OC ya vinculadas antes de confirmar el cambio de proveedor.</p>}
      {lockedSupplier ? <DefList items={[[ 'Proveedor confirmado', invoice?.supplierName || order?.supplierName || lockedSupplier ]]} /> : (
        <SelectField entity="suppliers" label="Proveedor de la factura" value={supplierId} options={[]} placeholder="Elegí el proveedor" required
          onChange={(event) => changeSupplier(event.target.value)} />
      )}
      {linkOnly && invoice ? <DefList items={[
        ['Factura', invoice.number],
        ['Importe total', invoiceMoney(invoice.amount, invoice.currency)],
        ['Carga', formatDateTime(invoice.createdAt)],
        ['Pago informativo', invoice.paymentStatus === 'PAID' ? 'Pagado' : invoice.paymentStatus === 'PENDING' ? 'Pendiente' : 'No informado'],
        ['CUIT del emisor', invoice.issuerTaxId ?? 'No informado'],
        ['Tipo de comprobante', invoice.documentType ?? 'No informado'],
        ['Fecha de emisión', invoice.issuedAt ?? 'No informada'],
      ]} /> : (
        <>
          <div className="formgrid">
            <TextField label="Número de factura" required maxLength={500} value={number} onChange={(event) => setNumber(event.target.value)} />
            <TextField label="Importe total" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
            <TextField label="Moneda de factura" minLength={3} maxLength={3} pattern="[A-Za-z]{3}" placeholder="Ej. ARS" value={currency}
              onChange={(event) => setCurrency(event.target.value.toUpperCase())} />
          </div>
          <details open={prefill ? true : undefined}>
            <summary>Datos adicionales</summary>
            <div className="formgrid">
              <TextField label="CUIT del emisor" value={issuerTaxId} onChange={(event) => setIssuerTaxId(event.target.value)} />
              <TextField label="Tipo de comprobante" type="number" min={1} max={2147483647} step={1} value={documentType} onChange={(event) => setDocumentType(event.target.value)} />
              <TextField label="Fecha de emisión" type="date" value={issuedAt} onChange={(event) => setIssuedAt(event.target.value)} />
            </div>
          </details>
        </>
      )}
      <h3>Órdenes vinculadas</h3>
      {prefill ? <p role="status">OC seleccionadas: {links.length}</p> : links.length === 0 && <p className="small muted">Sin órdenes vinculadas.</p>}
      {supplierChanged && <p role="status">Se quitaron las OC de la selección anterior. Revisá las órdenes del proveedor elegido.</p>}
      {links.map((link) => (
        <div key={orderKey(link)} className="formgrid">
          <TextField label={`Asignado a ${orderLabel(link)}`} inputMode="decimal" placeholder="No informado" value={link.allocation}
            hint={link.workName || undefined} onChange={(event) => setAllocation(orderKey(link), event.target.value)} />
          {(prefill || !order || orderKey(order) !== orderKey(link)) && <div className="row">
            <Button variant="ghost" onClick={() => removeLink(orderKey(link))}>
              Quitar OC-{link.orderNumber}
            </Button>
          </div>}
        </div>
      ))}
      {proposedAllocation && <div>
        <Button variant="sec" onClick={() => setAllocation(orderKey(links[0]), amount)}>Asignar el total a esta OC</Button>
      </div>}
      {supplierId && !mismatched && !!orderReferences?.length && !discardedSuggestions &&
        <OrderSuggestions references={orderReferences} supplierId={supplierId} links={links} onAdd={addLinks}
          onDiscard={() => setDiscardedSuggestions(true)} />}
      {supplierId && !mismatched && <OrderPicker key={supplierId} supplierId={supplierId} links={links}
        direct={!!prefill} initialOrderType={initialOrderType} onRemove={prefill ? removeLink : undefined}
        onPick={(link) => addLinks([link])} />}
      {formError && <p className="alert" role="alert">{formError}</p>}
      <ErrorBox error={mutation.error} />
      {mutation.error?.code === 'INVOICE_MATCH' && onReview &&
        <Button variant="sec" onClick={() => {
          const details = mutation.error?.details;
          const ids = Array.isArray(details) ? details.flatMap((item) => typeof item?.id === 'string' ? [item.id] : []) : undefined;
          onReview({ number: number.trim(), issuerTaxId: issuerTaxId.trim() || undefined, ids });
        }}>Revisar facturas coincidentes</Button>}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Button type="submit" loading={mutation.pending} disabled={mismatched}>
          {invoice ? linkOnly ? 'Confirmar vinculación' : 'Guardar corrección' : 'Registrar factura'}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={mutation.pending}>Cancelar</Button>
      </div>
    </form>
  );
}

type OrderChoiceLink = Omit<OrderLink, 'allocatedAmount'>;
type OrderRow = Schemas['OrderDetail'] | Schemas['HistoricalOrderListItem'];
const orderPaths = { OPERATIONAL: '/purchase-orders', HISTORICAL: '/historical-purchase-orders' } as const;

function compatibleOrder(row: OrderRow, supplierId: string, orderType: OrderLink['orderType'], number?: number) {
  const historical = orderType === 'HISTORICAL';
  return ('recordedAt' in row) === historical && (number === undefined || row.number === number) &&
    (row.supplierId === supplierId || (historical && number !== undefined && row.supplierId === null));
}

function orderChoice(row: OrderRow, orderType: OrderLink['orderType']): OrderChoiceLink {
  return { orderType, orderId: row.id, orderNumber: row.number, workId: row.workId,
    workName: 'recordedAt' in row ? row.workName || null : row.work?.name ?? null };
}

type SuggestionLookup = {
  number: number;
  matches: { row: OrderRow; orderType: OrderLink['orderType'] }[];
  failed: boolean;
};

function OrderSuggestions({ references, supplierId, links, onAdd, onDiscard }: {
  references: InvoiceOrderReference[];
  supplierId: string;
  links: DraftLink[];
  onAdd: (links: OrderChoiceLink[]) => void;
  onDiscard: () => void;
}) {
  const [results, setResults] = useState<SuggestionLookup[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function lookup() {
      // Each catalog has unique order numbers. Query both so a collision can be reviewed explicitly.
      for (const { number } of references) {
        const types = ['OPERATIONAL', 'HISTORICAL'] as const;
        const responses = await Promise.allSettled(types.map((type) =>
          api.get<Page<OrderRow>>(orderPaths[type], { number, pageSize: 1 }, signal)));
        if (signal.aborted) return;
        const matches = responses.flatMap((response, index) => response.status === 'fulfilled'
          ? response.value.data.filter((row) => row.number === number).map((row) => ({ row, orderType: types[index] }))
          : []);
        setResults((current) => [...current, { number, matches, failed: responses.some(({ status }) => status === 'rejected') }]);
      }
    }
    setResults([]);
    void lookup();
    return () => controller.abort();
  }, [references]);

  return <section className="stack" aria-label="Sugerencias de vinculación de OC">
    <h3>Sugerencias de vinculación de OC</h3>
    {results.length < references.length && <p role="status">Buscando las OC encontradas…</p>}
    <VerifiedOrders key={supplierId} supplierId={supplierId} results={results} links={links} onAdd={onAdd} />
    <div><Button variant="ghost" onClick={onDiscard}>Descartar sugerencias</Button></div>
  </section>;
}

function VerifiedOrders({ supplierId, results, links, onAdd }: {
  supplierId: string;
  results: SuggestionLookup[];
  links: DraftLink[];
  onAdd: (links: OrderChoiceLink[]) => void;
}) {
  const [checked, setChecked] = useState<string[]>([]);
  const linked = new Set(links.map(orderKey));
  const verified = results.map(({ matches, ...result }) => ({
    ...result, found: matches.length > 0,
    choices: matches.filter(({ row, orderType }) => compatibleOrder(row, supplierId, orderType, result.number))
      .map(({ row, orderType }) => ({ row, link: orderChoice(row, orderType) })),
  }));
  const selected = verified.flatMap(({ choices }) => choices.map(({ link }) => link))
    .filter((link) => checked.includes(orderKey(link)) && !linked.has(orderKey(link)));

  function add(orders: OrderChoiceLink[]) {
    onAdd(orders);
    setChecked((current) => current.filter((key) => !orders.some((link) => orderKey(link) === key)));
  }

  return <>
    {verified.map(({ number, found, choices, failed }) => <div key={number} className="stack">
      {failed && <p>No se pudo verificar la búsqueda completa de OC-{number}. Podés buscarla manualmente.</p>}
      {!failed && !choices.length && <p>{found
        ? `OC-${number} corresponde a otro proveedor.`
        : `No se encontró la OC-${number}. Podés buscarla manualmente.`}</p>}
      {choices.length > 1 && <p>Hay dos órdenes con el número {number}. Elegí la OC que corresponda.</p>}
      {choices.map(({ row, link }) => {
        const key = orderKey(link);
        const added = linked.has(key);
        const label = orderLabel(link);
        const archived = 'recordedAt' in row;
        return <Card key={key}>
          <div className="stack" style={{ overflowWrap: 'anywhere' }}>
            <strong>{label}</strong>
            <DefList items={[
              ['Obra', link.workName ?? (archived ? 'No informada' : 'Compra general')],
              ...(archived ? [['Proveedor original', row.supplierName || 'No informado']] as [string, string][] : []),
            ]} />
            {row.supplierId === null && <p className="small">Proveedor sin vincular. Verificá que corresponda antes de agregar la OC.</p>}
            {added ? <p>Agregada a la selección</p> : <div className="row" style={{ flexWrap: 'wrap' }}>
              <label>
                <input type="checkbox" checked={checked.includes(key)} onChange={(event) => {
                  const enabled = event.target.checked;
                  setChecked((current) => enabled ? [...current, key] : current.filter((item) => item !== key));
                }} /> Seleccionar {label}
              </label>
              <Button variant="sec" onClick={() => add([link])}>Agregar {label}</Button>
            </div>}
          </div>
        </Card>;
      })}
    </div>)}
    {selected.length > 0 && <div><Button variant="sec" onClick={() => add(selected)}>Agregar OC seleccionadas ({selected.length})</Button></div>}
  </>;
}

type OrderChoices = {
  supplierId: string;
  links: DraftLink[];
  onPick: (link: OrderChoiceLink) => void;
  onRemove?: (key: string) => void;
};

function OrderPicker({ direct, initialOrderType = 'OPERATIONAL', ...choices }: OrderChoices & {
  direct: boolean;
  initialOrderType?: OrderLink['orderType'];
}) {
  const [open, setOpen] = useState(false);
  const [orderType, setOrderType] = useState(initialOrderType);
  const [number, setNumber] = useState('');
  const [page, setPage] = useState(1);
  const exact = number.trim().replace(/^OC-\s*/i, '');
  const valid = /^\d+$/.test(exact) && Number(exact) > 0 && Number(exact) <= 2147483647;
  const queryNumber = valid ? Number(exact) : undefined;
  const picker = (direct || open) && <div className="stack" role="region" aria-label="Órdenes del proveedor">
    <div className="formgrid">
      <SelectField label="Origen de la OC" value={orderType} options={[
        { value: 'OPERATIONAL', label: 'Operativas' }, { value: 'HISTORICAL', label: 'Históricas' },
      ]} onChange={(event) => { setOrderType(event.target.value as OrderLink['orderType']); setPage(1); }} />
      <TextField label="Número de OC para vincular" type="search" value={number} onChange={(event) => { setNumber(event.target.value); setPage(1); }}
        onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
        error={exact && !valid ? 'Ingresá un número de OC válido.' : undefined} />
    </div>
    {(!exact || valid) && <OrderChoicePage key={`${orderType}:${queryNumber ?? ''}:${page}`} {...choices}
      orderType={orderType} number={queryNumber} page={page} setPage={setPage} />}
  </div>;
  return direct ? picker : (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Buscar otras OC del proveedor</summary>
      {picker}
    </details>
  );
}

function OrderChoicePage({ supplierId, orderType, number, page, setPage, links, onPick, onRemove }: OrderChoices & {
  orderType: OrderLink['orderType']; number?: number; page: number; setPage: (page: number) => void;
}) {
  const historical = orderType === 'HISTORICAL';
  const includeUnmatchedSupplier = historical && number !== undefined;
  const list = useApi<Page<OrderRow>>(
    orderPaths[orderType],
    { supplierId, number, includeUnmatchedSupplier: includeUnmatchedSupplier || undefined, page, pageSize: 10 });
  if (list.error) return <ErrorBox error={list.error} onRetry={list.reload} />;
  if (list.loading || !list.data) return <Loading />;
  const rows = list.data.data.filter((row) => compatibleOrder(row, supplierId, orderType, number));
  return <>
    {!rows.length && <Empty title="Sin órdenes compatibles" />}
    {rows.map((row) => {
      const archived = 'recordedAt' in row;
      const link = orderChoice(row, orderType);
      const selected = links.some((item) => orderKey(item) === orderKey(link));
      return <Card key={row.id}>
        <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap', justifyContent: 'space-between', overflowWrap: 'anywhere' }}>
          <div className="stack" style={{ minWidth: 0 }}>
            <strong>{orderLabel(link)}{selected ? ' · Seleccionada' : ''}</strong>
            <DefList items={[
              [archived ? 'Fecha de registro' : 'Fecha', formatDate(archived ? row.recordedAt : row.createdAt)],
              ['Obra', link.workName ?? (archived ? 'No informada' : 'Compra general')],
              ['Facturas asociadas', <OrderInvoiceReferences orderType={orderType} orderId={row.id} />],
              ...(archived && row.supplierId === null ? [
                ['Proveedor original', row.supplierName || 'No informado'],
              ] as [string, string][] : []),
            ]} />
            {row.supplierId === null && <p className="small">Proveedor sin vincular. Verificá que corresponda antes de agregar la OC.</p>}
          </div>
          <Button variant="sec" disabled={selected && !onRemove}
            aria-label={selected && onRemove ? `Quitar OC-${row.number} de la selección` : undefined}
            onClick={() => selected ? onRemove?.(orderKey(link)) : onPick(link)}>
            {selected ? onRemove ? `Quitar OC-${row.number}` : 'Seleccionada' : `Agregar OC-${row.number}`}
          </Button>
        </div>
      </Card>;
    })}
    <PagerBar pagination={list.data.pagination} page={page} setPage={setPage} />
  </>;
}

function OrderInvoiceReferences({ orderType, orderId }: Pick<OrderLink, 'orderType' | 'orderId'>) {
  const [page, setPage] = useState(1);
  const invoices = useApi<Page<Schemas['PurchaseInvoiceListItem']>>('/purchase-invoices', { orderType, orderId, page, pageSize: 10 });
  if (invoices.error) return <>No se pudieron consultar las facturas asociadas.{' '}
    <Button variant="ghost" size="sm" onClick={invoices.reload}>Reintentar</Button>
  </>;
  const pagination = invoices.data?.pagination;
  return <>
    {invoices.loading || pagination?.page !== page ? 'Consultando facturas asociadas…' :
      pagination.total ? `${pagination.total} en total · ${invoices.data?.data.map(({ number }) => number).join(', ')}` : 'Sin facturas asociadas'}
    {pagination && pagination.total > pagination.pageSize && <span className="row">
      <Button variant="ghost" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Comprobantes anteriores</Button>
      <Button variant="ghost" size="sm" disabled={page * pagination.pageSize >= pagination.total}
        onClick={() => setPage(page + 1)}>Más comprobantes</Button>
    </span>}
  </>;
}
