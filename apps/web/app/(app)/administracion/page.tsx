'use client';
import { useEffect, useRef, useState } from 'react';
import { Page, RequirePerm } from '@/components/shell';
import {
  Button,
  Card,
  Confirm,
  DataTable,
  DefList,
  ErrorBox,
  Loading,
  PagerBar,
  Pill,
  TextField,
  SelectField,
  useToast,
} from '@/components/ui';
import { useApi, usePaged, useMutation } from '@/lib/hooks';
import { api, type Schemas } from '@/lib/api';
import { useSession } from '@/lib/session';
import { formatDateTime, formatMoney, formatQty } from '@/lib/format';
import { ORDER_STATUS } from '@/components/compras/common';
import { InvoiceForm, invoiceMoney, orderLabel } from '@/components/compras/InvoiceForm';
import { InvoicePdfImport } from '@/components/compras/InvoicePdfImport';
import { InvoiceDetail, InvoicePayment } from '@/components/compras/OrderInvoices';
export default function Administration() {
  const { can } = useSession();
  return (
    <RequirePerm ok={can('invoiceAdmin')}>
      <Invoices />
    </RequirePerm>
  );
}
type InvoiceRow = Schemas['PurchaseInvoiceListItem'];
type InvoiceLink = Schemas['PurchaseInvoiceOrderLink'];

function Invoices() {
  const { can } = useSession();
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState('');
  const [purchase, setPurchase] = useState<InvoiceLink>();
  const [number, setNumber] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [workName, setWorkName] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');
  const exact = orderNumber.trim().replace(/^OC-/i, '');
  const validOrder = !exact || (/^\d+$/.test(exact) && Number(exact) > 0 && Number(exact) <= 2147483647);
  const list = usePaged<InvoiceRow>('/purchase-invoices', {
    number: number.trim(), supplierName: supplierName.trim(), workName: workName.trim(),
    orderNumber: validOrder ? exact : undefined, paymentStatus,
  });
  if (list.error?.code === 'FEATURE_NOT_ENABLED') return <Orders />;
  const edit = can('processPurchases');
  const works = (row: InvoiceRow) => [...new Set(row.links.map((link) => link.workName).filter(Boolean))].join(', ') || 'Sin obra informada';
  function select(id: string) {
    setAdding(false);
    setSelected(id);
    setPurchase(undefined);
  }
  return (
    <Page title="Factura y pago informativo" crumb="Compras" actions={edit && !adding && !importing && <>
      <Button onClick={() => { select(''); setAdding(true); }}>Agregar factura</Button>
      <Button variant="sec" onClick={() => { select(''); setImporting(true); }}>Cargar PDF</Button>
    </>}>
      <Card bodyClass="">
        <div className="filters">
          <TextField label="Buscar número de factura" type="search" maxLength={500} value={number} onChange={(event) => setNumber(event.target.value)} />
          <TextField label="Proveedor" type="search" maxLength={500} value={supplierName} onChange={(event) => setSupplierName(event.target.value)} />
          <TextField label="Obra" type="search" maxLength={500} value={workName} onChange={(event) => setWorkName(event.target.value)} />
          <TextField label="Número de OC" type="search" value={orderNumber} onChange={(event) => setOrderNumber(event.target.value)}
            error={validOrder ? undefined : 'Ingresá un número de OC válido.'} />
          <SelectField label="Pago informativo" value={paymentStatus} onChange={(event) => setPaymentStatus(event.target.value)}
            placeholder="Todos" options={[{ value: 'PENDING', label: 'Pendiente' }, { value: 'PAID', label: 'Pagado' }, { value: 'UNKNOWN', label: 'No informado' }]} />
        </div>
        {validOrder && (list.loading || (!list.data && !list.error) ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> :
          <>
            <DataTable rows={list.rows} rowKey={(row) => row.id} onRowClick={(row) => select(row.id)}
              columns={[
                { key: 'number', header: 'Número de factura', render: (row) => row.number },
                { key: 'supplier', header: 'Proveedor', render: (row) => row.supplierName },
                { key: 'orders', header: 'Órdenes vinculadas', render: (row) => row.orderCount },
                { key: 'works', header: 'Obras vinculadas', render: works },
                { key: 'amount', header: 'Importe total', render: (row) => invoiceMoney(row.amount, row.currency) },
                { key: 'payment', header: 'Pago informativo', render: (row) => <InvoicePayment status={row.paymentStatus} /> },
              ]}
              mobile={(row) => <DefList items={[
                ['Factura', row.number], ['Proveedor', row.supplierName], ['Órdenes vinculadas', row.orderCount],
                ['Obras vinculadas', works(row)], ['Importe total', invoiceMoney(row.amount, row.currency)],
                ['Pago informativo', <InvoicePayment status={row.paymentStatus} />],
              ]} />}
            />
            <PagerBar pagination={list.pagination} page={list.page} setPage={list.setPage} />
          </>)}
      </Card>
      {edit && importing && <InvoicePdfImport onClose={() => setImporting(false)} onSaved={list.reload} />}
      {adding && <InvoiceForm onCancel={() => setAdding(false)} onSaved={(invoice) => { select(invoice.id); list.reload(); }} />}
      {selected && <InvoiceDetail key={selected} id={selected} edit={edit} onSaved={list.reload} onClose={() => select('')} onOrder={setPurchase} />}
      {purchase && <InvoicePurchase key={purchase.orderId} link={purchase} onClose={() => setPurchase(undefined)} />}
    </Page>
  );
}

function InvoicePurchase({ link, onClose }: { link: InvoiceLink; onClose: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const result = useApi<{ data: Schemas['AdministrativeOrder'] }>(link.orderType === 'OPERATIONAL'
    ? `/order-administration/${encodeURIComponent(link.orderId)}` : null);
  useEffect(() => { if (result.data) heading.current?.focus(); }, [result.data]);
  return <Card title={orderLabel(link)} actions={<Button variant="ghost" onClick={onClose}>Cerrar orden</Button>}>
    {link.orderType === 'HISTORICAL' ? <DefList items={[
      ['Orden de compra', `OC-${link.orderNumber}`],
      ['Obra', link.workName || 'Sin obra informada'],
      ['Estado de la OC', 'Recibida · Histórica'],
    ]} /> : result.error ? <ErrorBox error={result.error} onRetry={result.reload} /> :
      result.data ? <PurchaseData order={result.data.data} heading={heading} /> : <Loading />}
  </Card>;
}

function Orders() {
  const list = usePaged<Schemas['AdministrativeOrder']>(
      '/order-administration',
    ),
    [selected, setSelected] = useState<Schemas['AdministrativeOrder']>(),
    { can } = useSession();
  return (
    <Page title="Factura y pago informativo" crumb="Compras">
      <Card>
        <p className="note">
          Referencias de las órdenes de compra. El estado informa un pago
          realizado fuera del sistema.
        </p>
      </Card>
      <Card bodyClass="">
        {list.loading ? (
          <Loading />
        ) : list.error ? (
          <ErrorBox error={list.error} onRetry={list.reload} />
        ) : (
          <DataTable
            rows={list.rows}
            rowKey={(o) => o.id}
            onRowClick={setSelected}
            columns={[
              { key: 'n', header: 'OC', render: (o) => `OC-${o.number}` },
              {
                key: 's',
                header: 'Proveedor / obra',
                render: (o) => (
                  <>
                    <b>{o.supplier.name}</b>
                    <div className="small muted">
                      {o.work?.name ?? 'Compra general'}
                    </div>
                  </>
                ),
              },
              {
                key: 'i',
                header: 'Factura',
                render: (o) => o.invoiceNumber ?? 'Sin referencia',
              },
              {
                key: 'a',
                header: 'Importe informado',
                render: (o) =>
                  formatMoney(o.invoiceInfo?.amount, o.invoiceInfo?.currency),
              },
              {
                key: 'p',
                header: 'Pago informativo',
                render: (o) => (
                  <Pill
                    tone={
                      o.invoiceInfo?.paymentStatus === 'PAID' ? 'ok' : 'warn'
                    }
                  >
                    {o.invoiceInfo?.paymentStatus === 'PAID'
                      ? 'Pagado'
                      : 'Pendiente'}
                  </Pill>
                ),
              },
            ]}
            mobile={(o) => (
              <div>
                <b>
                  OC-{o.number} · {o.supplier.name}
                </b>
                <div>
                  {o.invoiceNumber ?? 'Sin factura'} ·{' '}
                  {o.invoiceInfo?.paymentStatus === 'PAID'
                    ? 'Pagado'
                    : 'Pendiente'}
                </div>
              </div>
            )}
          />
        )}
        <PagerBar
          pagination={list.pagination}
          page={list.page}
          setPage={list.setPage}
        />
      </Card>
      {selected && (
        <Invoice
          key={`${selected.id}-${selected.invoiceInfo?.changedAt}`}
          order={selected}
          edit={can('processPurchases')}
          onSaved={() => {
            setSelected(undefined);
            list.reload();
          }}
        />
      )}
    </Page>
  );
}
function Invoice({
  order,
  edit,
  onSaved,
}: {
  order: Schemas['AdministrativeOrder'];
  edit: boolean;
  onSaved: () => void;
}) {
  const toast = useToast(),
    [number, setNumber] = useState(order.invoiceNumber ?? ''),
    [amount, setAmount] = useState(order.invoiceInfo?.amount ?? ''),
    [currency, setCurrency] = useState(order.invoiceInfo?.currency ?? 'ARS'),
    [confirmPayment, setConfirmPayment] = useState(false);
  const save = useMutation(() =>
    api.put(`/order-administration/${order.id}/invoice`, {
      invoiceNumber: number,
      amount: amount.replace(',', '.'),
      currency,
    }),
  );
  const payment = useMutation((_key: string, status: 'PAID' | 'PENDING') =>
    api.put(`/order-administration/${order.id}/payment`, {
      paymentStatus: status,
    }),
  );
  const isPaid = order.invoiceInfo?.paymentStatus === 'PAID';
  const nextStatus = isPaid ? 'Pendiente' : 'Pagado';
  const invoiceAmount = order.invoiceInfo?.amount;
  const invoiceCurrency = order.invoiceInfo?.currency;
  const purchaseHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    purchaseHeading.current?.focus();
  }, []);
  return (
    <Card title={`OC-${order.number} · ${order.supplier.name}`}>
      <div className="stack">
        <PurchaseData order={order} heading={purchaseHeading} />
        <section>
          <h3>Referencia de factura</h3>
          <DefList items={[
            ['Número registrado', order.invoiceNumber ?? 'Sin referencia'],
            ['Importe informado', invoiceAmount ? formatMoney(invoiceAmount, invoiceCurrency) : 'Sin importe informado'],
            ['Pago informativo', <Pill key="payment" tone={isPaid ? 'ok' : 'warn'}>{isPaid ? 'Pagado' : 'Pendiente'}</Pill>],
          ]} />
          {edit && (
            <div className="formgrid">
              <TextField
                label="Número de factura"
                value={number}
                onChange={(e) => setNumber(e.target.value)}
              />
              <TextField
                label="Importe de factura"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              <SelectField
                label="Moneda de factura"
                value={currency}
                options={[
                  { value: 'ARS', label: 'ARS' },
                  { value: 'USD', label: 'USD' },
                ]}
                onChange={(e) => setCurrency(e.target.value)}
              />
            </div>
          )}
          <p className="small muted">
            Carga: {formatDateTime(order.invoiceLoadedAt)} ·{' '}
            {order.invoiceLoadedByName ?? '—'}
            <br />
            Última actualización informativa:{' '}
            {formatDateTime(order.invoiceInfo?.changedAt)}
            {' · '}
            {order.informationChangedByName ?? '—'}
          </p>
          <div className="row">
            {edit && (
              <Button
                variant="sec"
                loading={save.pending}
                disabled={!number.trim() || !amount.trim()}
                onClick={async () => {
                  if (await save.run()) {
                    toast.success('Referencia de factura guardada');
                    onSaved();
                  }
                }}
              >
                Guardar referencia
              </Button>
            )}
            <Button
              disabled={!order.invoiceNumber || save.pending}
              onClick={() => setConfirmPayment(true)}
            >
              Marcar {nextStatus}
            </Button>
          </div>
          <ErrorBox error={save.error} />
        </section>
      </div>
      <Confirm
        open={confirmPayment}
        title={`Marcar ${nextStatus}`}
        confirmLabel={`Confirmar ${nextStatus}`}
        pending={payment.pending}
        error={payment.error}
        onClose={() => {
          setConfirmPayment(false);
          payment.reset();
        }}
        onConfirm={async () => {
          if (await payment.run(isPaid ? 'PENDING' : 'PAID')) {
            toast.success('Estado informativo actualizado');
            onSaved();
          }
        }}
      >
        <p>
          Vas a marcar como {nextStatus} la factura <b>{order.invoiceNumber}</b>,
          vinculada a <b>OC-{order.number}</b>, proveedor <b>{order.supplier.name}</b>
          {invoiceAmount ? <>, por <b>{formatMoney(invoiceAmount, invoiceCurrency)}</b>.</> : '. Esta factura no tiene importe informado.'}
          {' '}Esta acción registra un estado informativo y no realiza un pago real.
        </p>
      </Confirm>
    </Card>
  );
}

function PurchaseData({ order, heading }: { order: Schemas['AdministrativeOrder']; heading?: React.RefObject<HTMLHeadingElement | null> }) {
  return (
        <section>
          <h3 ref={heading} tabIndex={-1}>Datos de la compra</h3>
          <DefList items={[
            ['Orden de compra', `OC-${order.number}`],
            ['Proveedor', order.supplier.name],
            ['Obra', order.work ? `${order.work.code} · ${order.work.name}` : 'Compra general'],
            ['Fecha de la OC', formatDateTime(order.createdAt)],
            ['Estado de la OC', ORDER_STATUS[order.status][0]],
          ]} />
          <b>Materiales comprados</b>
          {order.items.length ? (
            <ul>
              {order.items.map((item, index) => (
                <li key={index}>{item.description} · {formatQty(item.quantity, item.unit)}</li>
              ))}
            </ul>
          ) : <p className="small muted">Sin materiales registrados.</p>}
        </section>
  );
}
