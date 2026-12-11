'use client';

import { useState, type ReactNode } from 'react';
import { Button, Card, Confirm, DataTable, DefList, Empty, ErrorBox, Loading, PagerBar, Pill, useToast } from '@/components/ui';
import { api, type Schemas } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useApi, useMutation, usePaged } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { InvoicePdfImport } from './InvoicePdfImport';
import { InvoiceForm, invoiceMoney, orderLabel, type InvoiceOrder } from './InvoiceForm';

type Invoice = Schemas['PurchaseInvoiceListItem'];
type Detail = Schemas['PurchaseInvoiceDetail'];
type Link = Schemas['PurchaseInvoiceOrderLink'];
type Payment = Schemas['PurchaseInvoicePaymentInput']['paymentStatus'];

export function InvoicePayment({ status }: { status: Invoice['paymentStatus'] }) {
  if (status === 'PAID') return <Pill tone="ok">Pagado</Pill>;
  if (status === 'PENDING') return <Pill tone="warn">Pendiente</Pill>;
  return <span>No informado</span>;
}

export function OrderInvoices({ order, fallback, onSaved }: {
  order: InvoiceOrder;
  fallback?: ReactNode;
  onSaved?: () => void;
}) {
  const list = usePaged<Invoice>('/purchase-invoices', { orderType: order.orderType, orderId: order.orderId });
  const { can } = useSession();
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState('');
  const refresh = () => { list.reload(); onSaved?.(); };
  if (list.error?.code === 'FEATURE_NOT_ENABLED') return fallback ?? null;
  const allocation = (row: Invoice) => row.links.find((link) => link.orderId === order.orderId && link.orderType === order.orderType)?.allocatedAmount ?? null;

  return (
    <>
      <Card title="Facturas" bodyClass="" actions={!adding && !importing && <>
        <Button size="sm" onClick={() => { setSelected(''); setAdding(true); }}>Agregar factura</Button>
        {can('processPurchases') && <Button variant="sec" size="sm" onClick={() => { setSelected(''); setImporting(true); }}>Cargar PDF</Button>}
      </>}>
        {list.loading || (!list.data && !list.error) ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : (
          <>
            <DataTable rows={list.rows} rowKey={(row) => row.id} onRowClick={(row) => { setAdding(false); setSelected(row.id); }}
              empty={<Empty title="Sin facturas asociadas" />}
              columns={[
                { key: 'number', header: 'Número', render: (row) => <><b>{row.number}</b>{row.orderCount > 1 && <div className="small">{row.orderCount} OC vinculadas</div>}</> },
                { key: 'total', header: 'Importe total', render: (row) => invoiceMoney(row.amount, row.currency) },
                { key: 'assigned', header: 'Asignado a esta OC', render: (row) => invoiceMoney(allocation(row), row.currency) },
                { key: 'payment', header: 'Pago informativo', render: (row) => <InvoicePayment status={row.paymentStatus} /> },
              ]}
              mobile={(row) => <DefList items={[
                ['Factura', row.number], ['Importe total', invoiceMoney(row.amount, row.currency)],
                ['Asignado a esta OC', invoiceMoney(allocation(row), row.currency)], ['Pago informativo', <InvoicePayment status={row.paymentStatus} />],
                ...(row.orderCount > 1 ? [['OC vinculadas', row.orderCount] as [string, ReactNode]] : []),
              ]} />}
            />
            <PagerBar pagination={list.pagination} page={list.page} setPage={list.setPage} />
          </>
        )}
      </Card>
      {can('processPurchases') && importing && <InvoicePdfImport order={order} onClose={() => setImporting(false)} onSaved={refresh} />}
      {adding && <InvoiceForm order={order} onCancel={() => setAdding(false)}
        onSaved={(invoice) => { setAdding(false); setSelected(invoice.id); refresh(); }} />}
      {selected && <InvoiceDetail key={selected} id={selected} edit onClose={() => setSelected('')} onSaved={refresh} />}
    </>
  );
}

export function InvoiceDetail({ id, edit, onSaved, onClose, onOrder }: {
  id: string;
  edit: boolean;
  onSaved: () => void;
  onClose: () => void;
  onOrder?: (link: Link) => void;
}) {
  const result = useApi<{ data: Detail }>(`/purchase-invoices/${encodeURIComponent(id)}`);
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<Payment>();
  const payment = useMutation((_key, paymentStatus: Payment) =>
    api.put<{ data: Detail }>(`/purchase-invoices/${encodeURIComponent(id)}/payment`, { paymentStatus }));
  const invoice = result.data?.data;
  if (result.error) return <Card title="Detalle de factura"><ErrorBox error={result.error} onRetry={result.reload} /></Card>;
  if (!invoice) return <Loading />;
  const statusLabel = status === 'PAID' ? 'Pagado' : 'Pendiente';
  function saved(updated: Detail) {
    result.setData({ data: updated });
    onSaved();
  }

  return (
    <>
      <Card title={`Factura ${invoice.number}`} actions={<Button variant="ghost" onClick={onClose}>Cerrar detalle</Button>}>
        <div className="stack">
          <DefList items={[
            ['Proveedor', invoice.supplierName], ['Importe total', invoiceMoney(invoice.amount, invoice.currency)],
            ['Pago informativo', <InvoicePayment status={invoice.paymentStatus} />],
            ['OC vinculadas', invoice.orderCount],
            ['Carga', `${formatDateTime(invoice.createdAt)} · ${invoice.createdByName}`],
            ['Última actualización informativa', `${formatDateTime(invoice.changedAt)} · ${invoice.changedByName}`],
            ...(invoice.issuedAt ? [['Fecha de emisión', invoice.issuedAt] as [string, ReactNode]] : []),
            ...(invoice.documentType !== null ? [['Tipo de comprobante', invoice.documentType] as [string, ReactNode]] : []),
            ...(invoice.issuerTaxId ? [['CUIT del emisor', invoice.issuerTaxId] as [string, ReactNode]] : []),
          ]} />
          <h3>Órdenes vinculadas</h3>
          <DataTable rows={invoice.links} rowKey={(link) => `${link.orderType}:${link.orderId}`} onRowClick={onOrder}
            empty={<Empty title="Sin órdenes vinculadas" />}
            columns={[
              { key: 'order', header: 'Orden', render: orderLabel },
              { key: 'work', header: 'Obra', render: (link) => link.workName || 'Sin obra informada' },
              { key: 'amount', header: 'Importe asignado', render: (link) => invoiceMoney(link.allocatedAmount, invoice.currency) },
            ]}
            mobile={(link) => <DefList items={[
              ['Orden', orderLabel(link)], ['Obra', link.workName || 'Sin obra informada'],
              ['Importe asignado', invoiceMoney(link.allocatedAmount, invoice.currency)],
            ]} />}
          />
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {edit && !editing && <Button variant="sec" onClick={() => setEditing(true)}>Corregir o vincular OC</Button>}
            {invoice.paymentStatus !== 'PAID' && <Button onClick={() => setStatus('PAID')}>Marcar Pagado</Button>}
            {invoice.paymentStatus !== 'PENDING' && <Button variant="sec" onClick={() => setStatus('PENDING')}>Marcar Pendiente</Button>}
          </div>
        </div>
      </Card>
      {editing && <InvoiceForm key={invoice.changedAt} invoice={invoice} onCancel={() => setEditing(false)}
        onSaved={(updated) => { setEditing(false); saved(updated); toast.success('Factura actualizada'); }} />}
      <Confirm open={!!status} title={`Marcar ${statusLabel}`} confirmLabel={`Confirmar ${statusLabel}`}
        pending={payment.pending} error={payment.error} onClose={() => { setStatus(undefined); payment.reset(); }}
        onConfirm={async () => {
          if (!status) return;
          const response = await payment.run(status);
          if (response) { setStatus(undefined); saved(response.data); toast.success('Estado informativo actualizado'); }
        }}>
        <p>La factura <b>{invoice.number}</b> de <b>{invoice.supplierName}</b>
          {invoice.amount !== null && <>, por <b>{invoiceMoney(invoice.amount, invoice.currency)}</b>,</>}
          {' '}quedará como {statusLabel}
          {invoice.links.length === 1 ? <> en <b>OC-{invoice.links[0].orderNumber}</b></> :
            invoice.links.length > 1 ? <> en las {invoice.orderCount} OC vinculadas</> : null}.
        </p>
        <p>Esta acción actualiza el estado informativo y no realiza un pago real.</p>
      </Confirm>
    </>
  );
}
