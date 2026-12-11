'use client';

import { useState, type FormEvent } from 'react';
import { Button, Card, DefList, Empty, ErrorBox, Loading, PagerBar, SelectField, TextField } from '@/components/ui';
import { api, type Schemas } from '@/lib/api';
import { compareDecimal, decimalToInput, formatDateTime, formatMoney, parseDecimalInput } from '@/lib/format';
import { useApi, useMutation, usePaged } from '@/lib/hooks';

type Invoice = Schemas['PurchaseInvoiceDetail'];
type InvoiceInput = Schemas['PurchaseInvoiceInput'];
type InvoiceUpdate = Schemas['PurchaseInvoiceUpdateInput'];
type OrderLink = Schemas['PurchaseInvoiceOrderLink'];
export type InvoiceOrder = Omit<OrderLink, 'allocatedAmount'> & { supplierId: string | null; supplierName: string };
type DraftLink = Omit<OrderLink, 'allocatedAmount'> & { allocation: string };
const origin = { OPERATIONAL: 'Operativa', HISTORICAL: 'Histórica' } as const;
const orderKey = (order: Pick<OrderLink, 'orderType' | 'orderId'>) => `${order.orderType}:${order.orderId}`;
export const orderLabel = (order: Pick<OrderLink, 'orderType' | 'orderNumber'>) =>
  `OC-${order.orderNumber} · ${origin[order.orderType]}`;
export const invoiceMoney = (amount: string | null, currency: string | null) =>
  amount === null ? 'No informado' : currency ? formatMoney(amount, currency) : `${formatMoney(amount)} · Moneda no informada`;

export function InvoiceForm({ order, invoice, onCancel, onSaved }: {
  order?: InvoiceOrder;
  invoice?: Invoice;
  onCancel: () => void;
  onSaved: (invoice: Invoice) => void;
}) {
  const [mode, setMode] = useState<'NEW' | 'EXISTING'>('NEW');
  const [selected, setSelected] = useState('');
  const [number, setNumber] = useState('');
  const [search, setSearch] = useState('');
  const matches = usePaged<Schemas['PurchaseInvoiceListItem']>(mode === 'EXISTING' && !selected ? '/purchase-invoices' : null, {
    supplierId: order?.supplierId,
    number: search || undefined,
  }, 10);
  const existing = useApi<{ data: Invoice }>(selected ? `/purchase-invoices/${encodeURIComponent(selected)}` : null);

  return (
    <Card title={invoice ? 'Corregir factura' : 'Agregar factura'}>
      {!invoice && (
        <SelectField label="Acción" value={mode} onChange={(event) => {
          setMode(event.target.value === 'EXISTING' ? 'EXISTING' : 'NEW');
          setSelected('');
        }} options={[{ value: 'NEW', label: 'Registrar una factura nueva' }, { value: 'EXISTING', label: 'Vincular una factura existente' }]} />
      )}
      {mode === 'NEW' || invoice ? (
        <InvoiceEditor key={invoice?.id} order={order} invoice={invoice} numberPreset={number} onCancel={onCancel} onSaved={onSaved}
          onReview={(value) => { setNumber(value); setSearch(value); setMode('EXISTING'); }} />
      ) : selected ? (
        existing.error ? <ErrorBox error={existing.error} onRetry={existing.reload} /> :
          existing.loading || existing.data?.data.id !== selected ? <Loading /> :
            <InvoiceEditor key={selected} order={order} invoice={existing.data.data} linkOnly
              onCancel={() => setSelected('')} onSaved={onSaved} />
      ) : (
        <div className="stack">
          <form className="filters" onSubmit={(event) => { event.preventDefault(); setSearch(number.trim()); }}>
            <TextField label="Número de factura existente" value={number} maxLength={500} onChange={(event) => setNumber(event.target.value)} />
            <Button type="submit" variant="sec">Buscar factura</Button>
          </form>
          {matches.loading || (!matches.data && !matches.error) ? <Loading /> : matches.error ?
            <ErrorBox error={matches.error} onRetry={matches.reload} /> : (
              <>
                {!matches.rows.length && <Empty title="Sin facturas que coincidan" />}
                {matches.rows.map((match) => (
                  <div key={match.id} className="row" style={{ flexWrap: 'wrap', justifyContent: 'space-between' }}>
                    <div>
                      <strong>{match.number} · {match.supplierName}</strong>
                      <div className="small">{invoiceMoney(match.amount, match.currency)} · {match.links.map(orderLabel).join(', ') || 'Sin OC'}</div>
                    </div>
                    <Button variant="sec" onClick={() => setSelected(match.id)}>Elegir factura {match.number}</Button>
                  </div>
                ))}
                <PagerBar pagination={matches.pagination} page={matches.page} setPage={matches.setPage} />
              </>
            )}
          <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
        </div>
      )}
    </Card>
  );
}

function InvoiceEditor({ order, invoice, numberPreset = '', linkOnly = false, onCancel, onSaved, onReview }: {
  order?: InvoiceOrder;
  invoice?: Invoice;
  numberPreset?: string;
  linkOnly?: boolean;
  onCancel: () => void;
  onSaved: (invoice: Invoice) => void;
  onReview?: (number: string) => void;
}) {
  const lockedSupplier = order?.supplierId ?? (linkOnly ? invoice?.supplierId : null);
  const [supplierId, setSupplierId] = useState(invoice?.supplierId ?? order?.supplierId ?? '');
  const [number, setNumber] = useState(invoice?.number ?? numberPreset);
  const [amount, setAmount] = useState(decimalToInput(invoice?.amount));
  const [currency, setCurrency] = useState(invoice?.currency ?? '');
  const [documentType, setDocumentType] = useState(invoice?.documentType?.toString() ?? '');
  const [issuerTaxId, setIssuerTaxId] = useState(invoice?.issuerTaxId ?? '');
  const [issuedAt, setIssuedAt] = useState(invoice?.issuedAt ?? '');
  const [links, setLinks] = useState<DraftLink[]>(() => {
    const current = (invoice?.links ?? []).map(({ allocatedAmount, ...link }) => ({ ...link, allocation: decimalToInput(allocatedAmount) }));
    if (order && !current.some((link) => orderKey(order) === orderKey(link))) current.push({ ...order, allocation: '' });
    return current;
  });
  const [formError, setFormError] = useState('');
  const mutation = useMutation((key, body: InvoiceInput | InvoiceUpdate) => invoice
    ? api.put<{ data: Invoice }>(`/purchase-invoices/${encodeURIComponent(invoice.id)}`, body)
    : api.post<{ data: Invoice }>('/purchase-invoices', body, { idempotencyKey: key }));
  const parsedAmount = parseDecimalInput(amount);
  const canReuseUnknownCurrency = !!(invoice?.amount && invoice.currency === null && parsedAmount !== null && compareDecimal(parsedAmount, invoice.amount) === 0);
  const proposedAllocation = !invoice && links.length === 1 && parsedAmount !== null && !links[0].allocation;
  const mismatched = !!(order?.supplierId && invoice?.supplierId && order.supplierId !== invoice.supplierId);
  function setAllocation(key: string, allocation: string) {
    setLinks((current) => current.map((link) => orderKey(link) === key ? { ...link, allocation } : link));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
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
      {mismatched && <p role="alert">El proveedor de esta factura no corresponde a la OC.</p>}
      {lockedSupplier ? <DefList items={[[ 'Proveedor confirmado', invoice?.supplierName || order?.supplierName || lockedSupplier ]]} /> : (
        <SelectField entity="suppliers" label="Proveedor de la factura" value={supplierId} options={[]} placeholder="Elegí el proveedor" required
          onChange={(event) => setSupplierId(event.target.value)} />
      )}
      {linkOnly && invoice ? <DefList items={[
        ['Factura', invoice.number],
        ['Importe total', invoiceMoney(invoice.amount, invoice.currency)],
        ['Carga', formatDateTime(invoice.createdAt)],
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
          <details>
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
      {links.length === 0 && <p className="small muted">Sin órdenes vinculadas.</p>}
      {links.map((link) => (
        <div key={orderKey(link)} className="formgrid">
          <TextField label={`Asignado a ${orderLabel(link)}`} inputMode="decimal" placeholder="No informado" value={link.allocation}
            hint={link.workName || undefined} onChange={(event) => setAllocation(orderKey(link), event.target.value)} />
          {(!order || orderKey(order) !== orderKey(link)) && <div className="row">
            <Button variant="ghost" onClick={() => setLinks((current) => current.filter((item) => orderKey(item) !== orderKey(link)))}>
              Quitar OC-{link.orderNumber}
            </Button>
          </div>}
        </div>
      ))}
      {proposedAllocation && <div>
        <Button variant="sec" onClick={() => setAllocation(orderKey(links[0]), amount)}>Asignar el total a esta OC</Button>
      </div>}
      {supplierId && !mismatched && <OrderPicker key={supplierId} supplierId={supplierId} links={links}
        onPick={(link) => setLinks((current) => [...current, { ...link, allocation: '' }])} />}
      {formError && <p className="alert" role="alert">{formError}</p>}
      <ErrorBox error={mutation.error} />
      {mutation.error?.code === 'INVOICE_MATCH' && onReview &&
        <Button variant="sec" onClick={() => onReview(number.trim())}>Revisar facturas coincidentes</Button>}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Button type="submit" loading={mutation.pending} disabled={mismatched}>
          {invoice ? linkOnly ? 'Confirmar vinculación' : 'Guardar corrección' : 'Registrar factura'}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={mutation.pending}>Cancelar</Button>
      </div>
    </form>
  );
}

function OrderPicker({ supplierId, links, onPick }: {
  supplierId: string; links: DraftLink[]; onPick: (link: Omit<OrderLink, 'allocatedAmount'>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [orderType, setOrderType] = useState<OrderLink['orderType']>('OPERATIONAL');
  const [number, setNumber] = useState('');
  const historical = orderType === 'HISTORICAL';
  const exact = number.trim().replace(/^OC-/i, '');
  const valid = /^\d+$/.test(exact) && Number(exact) > 0 && Number(exact) <= 2147483647;
  const list = usePaged<Schemas['OrderDetail'] | Schemas['HistoricalOrderListItem']>(
    open && (!exact || valid) ? historical ? '/historical-purchase-orders' : '/purchase-orders' : null,
    { supplierId, number: valid ? exact : undefined, ...(historical ? { includeUnmatchedSupplier: true } : {}) }, 10);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Buscar otras OC del proveedor</summary>
      {open && <div className="stack">
        <div className="formgrid">
          <SelectField label="Origen de la OC" value={orderType} options={[
            { value: 'OPERATIONAL', label: 'Operativas' }, { value: 'HISTORICAL', label: 'Históricas' },
          ]} onChange={(event) => setOrderType(event.target.value as OrderLink['orderType'])} />
          <TextField label="Número de OC para vincular" type="search" value={number} onChange={(event) => setNumber(event.target.value)}
            error={exact && !valid ? 'Ingresá un número de OC válido.' : undefined} />
        </div>
        {(!exact || valid) && (list.loading || (!list.data && !list.error) ? <Loading /> : list.error ?
          <ErrorBox error={list.error} onRetry={list.reload} /> : (
            <>
              {!list.rows.length && <Empty title="Sin órdenes compatibles" />}
              {list.rows.filter((row) => ('supplierName' in row) === historical).map((row) => {
                const link = { orderType, orderId: row.id, orderNumber: row.number, workId: row.workId,
                  workName: 'workName' in row ? row.workName || null : null };
                const selected = links.some((item) => orderKey(item) === orderKey(link));
                return <div className="row" key={row.id} style={{ flexWrap: 'wrap', justifyContent: 'space-between' }}>
                  <span>{orderLabel(link)}{!row.supplierId ? ' · Proveedor sin vincular' : ''}</span>
                  <Button variant="sec" disabled={selected} onClick={() => onPick(link)}>
                    {selected ? 'Seleccionada' : `Agregar OC-${row.number}`}
                  </Button>
                </div>;
              })}
              <PagerBar pagination={list.pagination} page={list.page} setPage={list.setPage} />
            </>
          ))}
      </div>}
    </details>
  );
}
