'use client';
import { OrderInvoices } from '@/components/compras/OrderInvoices';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, Pencil, PackageCheck, Send, Share2, XCircle } from 'lucide-react';
import { Page, RequirePerm } from '@/components/shell';
import { Button, Card, Confirm, DataTable, DefList, ErrorBox, Loading, Modal, Mono, TextArea, TextField, useToast } from '@/components/ui';
import { api, onUnauthorized, type Schemas } from '@/lib/api';
import { useApi, useMutation } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { formatDateTime, formatMoney, formatQty, parseDecimalInput } from '@/lib/format';
import { AmountWarning, HistoryTimeline, LOCATION_KIND, LookupGate, ORDER_STATUS, OrderTotal, OrderUnitPrice, StatusPill, TAX_BASIS, useLookups, type OrderDetail, type VisibleOrder } from '@/components/compras/common';
import { QuantityWarning } from '@/components/compras/QuantityWarning';
import { CommercialLines, lineFrom, toCommercial, type LineDraft } from '@/components/compras/CommercialLines';
import { ReceiptForm, ReceiptHistory, canReceive } from '@/components/compras/Receipts';

const isFull = (o: VisibleOrder): o is OrderDetail => 'supplierId' in o;
/** Renglón visible: ChiefOrder no trae precios ni importes. */
type PricedLine = OrderDetail['lines'][number];
type Line = PricedLine | Schemas['ChiefOrderLine'];

function LineAmount({ line, currency }: { line: PricedLine; currency: string }) {
  if (line.priceStatus === 'PENDING') return <>Pendiente</>;
  if (line.lineAmount === null)
    return (
      <span className="small" style={{ color: 'var(--warn)' }} data-testid="oc-line-amount-missing" title="Importe no calculado: falta definir política de redondeo (validación CEO pendiente)">
        No calculado
      </span>
    );
  return <span data-testid="oc-line-amount">{formatMoney(line.lineAmount, currency)}</span>;
}

function OrderPdfActions({ id, number, shareable }: { id: string; number: OrderDetail['number']; shareable: boolean }) {
  const toast = useToast();
  const [supported, setSupported] = useState(false);
  const [prepared, setPrepared] = useState<File | null>(null);
  const [busy, setBusy] = useState<'download' | 'share' | null>(null);
  const operation = useRef<AbortController | null>(null);
  const path = `/purchase-orders/${id}/pdf`;
  const filename = `OC-${number}.pdf`;

  useEffect(() => {
    if (!shareable) return;
    const touch = window.matchMedia('(pointer: coarse)');
    const checkSupport = () => setSupported(
      touch.matches &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [new File(['%PDF-'], filename, { type: 'application/pdf' })] }),
    );
    checkSupport();
    touch.addEventListener('change', checkSupport);
    return () => touch.removeEventListener('change', checkSupport);
  }, [filename, shareable]);

  useLayoutEffect(() => {
    const discard = () => {
      operation.current?.abort();
      setPrepared(null);
    };
    const unsubscribe = onUnauthorized(discard);
    window.addEventListener('pagehide', discard);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', discard);
      operation.current?.abort();
      operation.current = null;
    };
  }, []);

  const pdf = async (action: 'download' | 'share') => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    setBusy(action);
    setPrepared(null);
    try {
      if (action === 'download') {
        await api.download(path, undefined, filename);
        if (!signal.aborted) toast.success('PDF de la orden descargado', { description: filename });
        return;
      }

      let file = prepared;
      if (!file) {
        const { blob } = await api.binary(path, { signal }, filename, true);
        if (signal.aborted) return;
        file = new File([blob], filename, { type: 'application/pdf' });
      }
      const data = { files: [file] };
      if (!navigator.canShare(data)) {
        setSupported(false);
        throw new Error('Este dispositivo no puede compartir el archivo. Podés descargarlo con el botón PDF.');
      }

      const active = navigator.userActivation?.isActive;
      if (!prepared && active === false) {
        setPrepared(file);
        return;
      }
      try {
        await navigator.share(data);
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof DOMException) {
          if (e.name === 'AbortError') return;
          // El navegador puede exigir otro gesto al volver de la petición.
          if (!prepared && e.name === 'NotAllowedError') {
            setPrepared(file);
            return;
          }
        }
        throw new Error('Volvé a intentar o descargá el archivo con el botón PDF.');
      }
    } catch (e) {
      if (!signal.aborted) {
        toast.failure(action === 'share' ? 'No se pudo compartir el PDF' : 'No se pudo descargar el PDF', e);
      }
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setBusy(null);
      }
    }
  };

  return (
    <>
      <Button variant="sec" onClick={() => pdf('download')} disabled={!!busy} loading={busy === 'download'}>
        <Download size={16} /> PDF
      </Button>
      {shareable && supported && (
        <Button variant="sec" onClick={() => pdf('share')} disabled={!!busy} loading={busy === 'share'}>
          <Share2 size={16} /> {prepared ? 'Compartir PDF preparado' : 'Compartir PDF'}
        </Button>
      )}
    </>
  );
}

function Detalle({ id }: { id: string }) {
  const { can, user } = useSession();
  const toast = useToast();
  const lk = useLookups({ suppliers: true });
  const o = useApi<{ data: VisibleOrder }>(`/purchase-orders/${id}`);
  const [tick, setTick] = useState(0);
  const [status, setStatus] = useState<'ISSUED' | 'CANCELLED' | null>(null);
  const [editing, setEditing] = useState(false);
  const [updatingPrices, setUpdatingPrices] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const changeStatus = useMutation((_k: string, s: 'ISSUED' | 'CANCELLED') => api.post(`/purchase-orders/${id}/status`, { status: s }));
  const refresh = () => {
    o.reload();
    setTick((t) => t + 1);
  };

  const crumb = <Link href="/ordenes">Órdenes de compra</Link>;
  if (o.error) return <Page title="Orden de compra" crumb={crumb}><ErrorBox error={o.error} onRetry={o.reload} /></Page>;
  if (!o.data) return <Page title="Orden de compra" crumb={crumb}><Loading /></Page>;
  const ord = o.data.data;
  const full = isFull(ord) ? ord : null;
  const manage = can('processPurchases') && !!full;
  const issued = ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED'].includes(ord.status);
  const canUpdatePrices = manage && issued;

  const doStatus = async () => {
    if (!status) return;
    const r = await changeStatus.run(status);
    if (r !== undefined) {
      toast.success(status === 'ISSUED' ? `Orden OC-${ord.number} emitida` : `Orden OC-${ord.number} anulada`);
      setStatus(null);
    }
    refresh();
  };

  return (
    <Page
      title={`OC-${ord.number}`}
      crumb={crumb}
      actions={
        <>
          {can('readEconomic') && full && (
            <OrderPdfActions key={`${user?.id}:${tick}:${full.updatedAt}`} id={id} number={ord.number} shareable={issued && !o.loading} />
          )}
          {manage && ord.status === 'DRAFT' && (
            <Button variant="sec" onClick={() => setEditing(true)}>
              <Pencil size={16} /> Editar borrador
            </Button>
          )}
          {canUpdatePrices && (
            <Button variant="sec" onClick={() => setUpdatingPrices(true)}>Actualizar precios</Button>
          )}
          {manage && ord.status === 'DRAFT' && (
            <Button onClick={() => setStatus('ISSUED')}>
              <Send size={16} /> Emitir
            </Button>
          )}
          {manage && (ord.status === 'DRAFT' || ord.status === 'ISSUED') && (
            <Button variant="danger" onClick={() => setStatus('CANCELLED')}>
              <XCircle size={16} /> Anular
            </Button>
          )}
          {can('receive') && canReceive(ord) && !receiving && (
            <Button variant="ok" onClick={() => setReceiving(true)}>
              <PackageCheck size={16} /> Recibir
            </Button>
          )}
        </>
      }
    >
      <LookupGate lk={lk}>
        <Card title="Datos de la orden" actions={<StatusPill map={ORDER_STATUS} value={ord.status} />}>
          <DefList
            items={[
              ['Obra', full?.work ? `${full.work.code} · ${full.work.name}` : lk.workName(ord.workId)],
              ['Destino', ord.destination ? `${ord.destination.name} (${LOCATION_KIND[ord.destination.kind]})` : lk.locationName(ord.destinationId)],
              ...(full
                ? ([
                    ['Proveedor', full.supplier ? `${full.supplier.code} · ${full.supplier.name}` : lk.supplierName(full.supplierId)],
                    ['Moneda / base impositiva', <span key="m" data-testid="oc-currency-taxbasis">{full.currency} · {TAX_BASIS[full.taxBasis]}</span>],
                  ] as [string, React.ReactNode][])
                : []),
              ['Creada por', ord.createdByName ?? '—'],
              ['Pedido', ord.requestId ? <Link key="p" href={`/pedidos/${ord.requestId}`}>Ver pedido</Link> : '—'],
              ['Creada', formatDateTime(ord.createdAt)],
              ...(full ? ([['Observaciones', full.notes || '—']] as [string, React.ReactNode][]) : []),
            ]}
          />
        </Card>

        <Card title="Renglones" bodyClass="">
          <DataTable
            rows={ord.lines as Line[]}
            rowKey={(l) => l.id}
            columns={[
              { key: 'm', header: 'Material', render: (l) => lk.materialLabel(l.materialId) },
              { key: 'q', header: 'Cantidad', align: 'r', render: (l) => formatQty(l.quantity, lk.unitOf(l.materialId)) },
              { key: 'r', header: 'Recibido', align: 'r', render: (l) => formatQty(l.receivedQuantity, lk.unitOf(l.materialId)) },
              { key: 'pe', header: 'Pendiente', align: 'r', render: (l) => <span data-testid="oc-line-pending">{formatQty(l.pendingQuantity, lk.unitOf(l.materialId))}</span> },
              ...(full
                ? [
                    { key: 'p', header: 'Precio', align: 'r' as const, render: (l: Line) => 'priceStatus' in l && <OrderUnitPrice line={l} currency={full.currency} /> },
                    { key: 'b', header: 'Por', align: 'r' as const, render: (l: Line) => 'baseQuantity' in l && formatQty(l.baseQuantity, lk.unitOf(l.materialId)) },
                    { key: 'i', header: 'Importe', align: 'r' as const, render: (l: Line) => 'priceStatus' in l && <LineAmount line={l} currency={full.currency} /> },
                  ]
                : []),
            ]}
            mobile={(l) => (
              <div className="stack" style={{ gap: 4 }}>
                <b>{lk.materialLabel(l.materialId)}</b>
                <span className="small">
                  Cantidad {formatQty(l.quantity, lk.unitOf(l.materialId))} · recibido {formatQty(l.receivedQuantity, lk.unitOf(l.materialId))} · pendiente{' '}
                  {formatQty(l.pendingQuantity, lk.unitOf(l.materialId))}
                </span>
                {full && 'priceStatus' in l && (
                  <span className="small muted">
                    <OrderUnitPrice line={l} currency={full.currency} /> · base {formatQty(l.baseQuantity, lk.unitOf(l.materialId))} · importe <LineAmount line={l} currency={full.currency} />
                  </span>
                )}
              </div>
            )}
          />
          {full && (
            <div className="bd stack" style={{ gap: 8 }}>
              <AmountWarning order={full} />
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                {full.totalAmount !== null && <span className="small muted">
                  Suma de importes en la base cargada ({full.currency} · {TAX_BASIS[full.taxBasis]}). No agrega ni descuenta IVA.
                </span>}
                <OrderTotal order={full} />
              </div>
            </div>
          )}
        </Card>

        {manage && ord.workId && ord.status !== 'CANCELLED' && ord.lines.length > 0 && (
          <QuantityWarning key={full?.updatedAt} showClear input={{
            workId: ord.workId,
            excludeOrderId: ord.id,
            lines: ord.lines.map(({ materialId, quantity }) => ({
              materialId,
              // Prisma serializa las cantidades pequeñas de la OC en notación científica.
              quantity: quantity.replace(/^(\d)(?:\.(\d+))?e-([78])$/i, (_, digit, fraction = '', exponent) =>
                `0.${'0'.repeat(exponent === '7' ? 6 : 7)}${digit}${fraction}`),
            })),
          }} />
        )}

        {receiving && canReceive(ord) && <ReceiptForm order={ord} lk={lk} onDone={() => { setReceiving(false); refresh(); }} />}
        <ReceiptHistory key={`r${tick}`} order={ord} lk={lk} />

        {manage && full && <OrderInvoices onSaved={refresh} order={{
          orderType: 'OPERATIONAL', orderId: full.id, orderNumber: full.number,
          supplierId: full.supplierId, supplierName: full.supplier?.name ?? lk.supplierName(full.supplierId),
          workId: full.workId, workName: full.workId ? lk.workName(full.workId) : null,
        }} fallback={<InvoiceRef order={full} onSaved={refresh} />} />}
        {!manage && can('readEconomic') && full?.invoiceNumber && (
          <Card title="Referencia de factura"><DefList items={[[ 'Número de factura', full.invoiceNumber ]]} /></Card>
        )}
        {can('readEconomic') && full && <HistoryTimeline key={`h${tick}`} path={`/purchase-orders/${id}/history`} statusMap={ORDER_STATUS} title="Historial de la OC" locationName={lk.locationName} />}

        {editing && full && <EditDraft order={full} lk={lk} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); refresh(); }} />}
        {updatingPrices && canUpdatePrices && full && (
          <UpdatePrices order={full} lk={lk} onClose={() => setUpdatingPrices(false)} onSaved={() => { setUpdatingPrices(false); refresh(); }} />
        )}
        <Confirm
          open={!!status}
          title={status === 'ISSUED' ? `Emitir OC-${ord.number}` : `Anular OC-${ord.number}`}
          tone={status === 'CANCELLED' ? 'danger' : 'primary'}
          confirmLabel={status === 'ISSUED' ? 'Emitir' : 'Anular'}
          pending={changeStatus.pending}
          error={changeStatus.error}
          onClose={() => {
            setStatus(null);
            changeStatus.reset();
          }}
          onConfirm={doStatus}
        >
          {status === 'ISSUED'
            ? 'Se habilitará la recepción y se conservará el PDF con los precios informados al emitir.'
            : 'La OC quedará anulada. No puede anularse si ya tiene recepciones.'}
        </Confirm>
      </LookupGate>
    </Page>
  );
}

function UpdatePrices({ order, lk, onClose, onSaved }: { order: OrderDetail; lk: ReturnType<typeof useLookups>; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const save = useMutation((_k: string, body: Schemas['OrderPricesInput']) => api.put(`/purchase-orders/${order.id}/prices`, body));
  const changes = Object.entries(values).filter(([, value]) => value.trim()).map(([orderLineId, value]) => ({
    orderLineId,
    unitPrice: parseDecimalInput(value),
  }));
  const invalid = changes.some(({ unitPrice }) => unitPrice === null || !/^\d{1,16}(\.\d{1,8})?$/.test(unitPrice));
  const submit = async () => {
    if (invalid || !changes.length) return;
    const result = await save.run({ lines: changes.map(({ orderLineId, unitPrice }) => ({ orderLineId, unitPrice: unitPrice! })) });
    if (result !== undefined) {
      toast.success('Precios confirmados');
      onSaved();
    }
  };
  return (
    <Modal open side title="Actualizar precios" onClose={save.pending ? () => {} : onClose}
      footer={<>
        <Button variant="sec" onClick={onClose} disabled={save.pending}>Cancelar</Button>
        <Button onClick={submit} disabled={invalid || !changes.length} loading={save.pending}>Confirmar precios</Button>
      </>}
    >
      <p className="hint">Completá los precios confirmados. Los campos vacíos conservan su valor actual. El PDF emitido conserva sus importes originales.</p>
      {order.lines.map((line) => (
        <div className="stack" key={line.id}>
          <TextField
            label={`Precio confirmado · ${lk.materialLabel(line.materialId)} (${order.currency})`}
            inputMode="decimal"
            value={values[line.id] ?? ''}
            disabled={save.pending}
            onChange={(e) => setValues((current) => ({ ...current, [line.id]: e.target.value }))}
          />
          <span className="small">Por {formatQty(line.baseQuantity, lk.unitOf(line.materialId))} · actual <OrderUnitPrice line={line} currency={order.currency} /></span>
        </div>
      ))}
      {invalid && <p role="alert">Ingresá un precio válido con hasta 8 decimales.</p>}
      <ErrorBox error={save.error} />
    </Modal>
  );
}

function InvoiceRef({ order, onSaved }: { order: OrderDetail; onSaved: () => void }) {
  const toast = useToast();
  const [value, setValue] = useState(order.invoiceNumber ?? '');
  const [confirm, setConfirm] = useState(false);
  const save = useMutation((_k: string, invoiceNumber: string) => api.put(`/purchase-orders/${order.id}/invoice-reference`, { invoiceNumber }));
  const submit = async () => {
    const r = await save.run(value.trim());
    if (r !== undefined) {
      toast.success('Número de factura guardado');
      setConfirm(false);
      onSaved();
    }
  };
  return (
    <Card title="Referencia de factura">
      <div className="stack">
        {order.invoiceNumber ? (
          <div className="small">
            Factura <Mono>{order.invoiceNumber}</Mono> · cargada el {formatDateTime(order.invoiceLoadedAt)} por {order.invoiceLoadedByName ?? 'Usuario'}
          </div>
        ) : (
          <div className="small muted">Sin factura referenciada.</div>
        )}
        <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <TextField label="N.º de factura" value={value} maxLength={500} onChange={(e) => setValue(e.target.value)} />
          </div>
          <Button variant="sec" disabled={!value.trim() || value.trim() === order.invoiceNumber} onClick={() => setConfirm(true)}>
            Guardar
          </Button>
        </div>
        <div className="small muted">Sólo se registra el número como referencia; no se cargan pagos ni adjuntos.</div>
      </div>
      <Confirm open={confirm} title="Guardar referencia de factura" pending={save.pending} error={save.error} onClose={() => setConfirm(false)} onConfirm={submit}>
        {order.invoiceNumber ? `Reemplaza la referencia ${order.invoiceNumber} por ${value.trim()}.` : `Se asocia la factura ${value.trim()} a OC-${order.number}.`}
      </Confirm>
    </Card>
  );
}

function EditDraft({ order, lk, onClose, onSaved }: { order: OrderDetail; lk: ReturnType<typeof useLookups>; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [notes, setNotes] = useState(order.notes ?? '');
  const [notesPublic,setNotesPublic]=useState(order.notesPublic??false);
  const [lines, setLines] = useState<LineDraft[]>(order.lines.map(lineFrom));
  const [errs, setErrs] = useState<Record<number, string>>({});
  const locked = !!order.quotationId;
  const save = useMutation((_k: string, body: { notes?: string; notesPublic?:boolean; lines?: Schemas['OrderLineInput'][] }) => api.patch(`/purchase-orders/${order.id}`, body));
  const submit = async () => {
    const body: { notes?: string; notesPublic?:boolean; lines?: Schemas['OrderLineInput'][] } = { notes, notesPublic };
    if (!locked) {
      const v = toCommercial(lines, true);
      setErrs(v.errors);
      if (!v.ok) return;
      body.lines = v.out;
    }
    const r = await save.run(body);
    if (r !== undefined) {
      toast.success('Los cambios del borrador se guardaron');
      onSaved();
    }
  };
  return (
    <Modal
      open
      side
      title={`Editar OC-${order.number}`}
      onClose={save.pending ? () => {} : onClose}
      footer={
        <>
          <Button variant="sec" onClick={onClose} disabled={save.pending}>Cancelar</Button>
          <Button onClick={submit} loading={save.pending}>Guardar cambios</Button>
        </>
      }
    >
      <TextArea label="Observaciones" value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} /><label className="row"><input type="checkbox" checked={notesPublic} onChange={e=>setNotesPublic(e.target.checked)}/>Incluir estas observaciones en la OC para el proveedor</label>
      {locked ? (
        <div className="note small">La OC está vinculada a una cotización seleccionada: sus renglones no se pueden modificar.</div>
      ) : (
        <CommercialLines lines={lines} onChange={setLines} supplierId={order.supplierId} lk={lk} lockMaterials={false} errors={errs} currency={order.currency} optionalPrice />
      )}
      <ErrorBox error={save.error} />
    </Modal>
  );
}

export default function OrdenDetallePage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  return (
    <RequirePerm ok={can('readOrders')}>
      <Detalle key={id} id={id} />
    </RequirePerm>
  );
}
