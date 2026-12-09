'use client';
// Recepción de OC (parcial o total) y su historial. Apto celular.
import { useState } from 'react';
import { PackageCheck } from 'lucide-react';
import { api, ApiError, type Schemas } from '@/lib/api';
import { useMutation, usePaged } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { compareDecimal, formatDateTime, formatQty } from '@/lib/format';
import { Button, Card, Confirm, DataTable, ErrorBox, Loading, PagerBar, SelectField, TextField, useToast } from '@/components/ui';
import { LOCATION_KIND, QtyInput, positiveQty, type Receipt, type useLookups, type VisibleOrder } from './common';
import './compras.css';

/** OrderDetail y ChiefOrder informan pendingQuantity por renglón (calculado por el servidor). */
type Line = { id: string; materialId: string; quantity: string; receivedQuantity: string; pendingQuantity: string };

export const canReceive = (o: VisibleOrder) => o.status === 'ISSUED' || o.status === 'PARTIALLY_RECEIVED';

function receiptQuantity(value: string) {
  // Prisma puede serializar cantidades pequeñas con exponente. Expandir sin redondear.
  const match = /^(\d)(?:\.(\d+))?e-([78])$/.exec(value);
  return match ? `0.${'0'.repeat(Number(match[3]) - 1)}${match[1]}${match[2] ?? ''}` : value;
}

export function ReceiptForm({ order, lk, onDone }: { order: VisibleOrder; lk: ReturnType<typeof useLookups>; onDone: () => void }) {
  const toast = useToast();
  const { user } = useSession();
  const isChief = user?.role === 'JEFE_OBRA';
  const lines = order.lines.map((line) => ({
    ...line,
    quantity: receiptQuantity(line.quantity),
    receivedQuantity: receiptQuantity(line.receivedQuantity),
    pendingQuantity: receiptQuantity(line.pendingQuantity),
  }));
  const locs = lk.locations.rows.filter((l) => l.active && (
    isChief ? l.kind === 'WORK' && !!order.workId && l.workId === order.workId
      : !l.workId || l.workId === order.workId
  ));
  const [selectedLocationId, setLocationId] = useState<string>();
  const locationId = selectedLocationId ?? (locs.some((l) => l.id === order.destinationId) ? order.destinationId : locs[0]?.id ?? '');
  const selectedLocation = locs.find((l) => l.id === locationId);
  const [deliveryNote, setDeliveryNote] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const [touched, setTouched] = useState(false);

  const pendingLines = lines.filter((l) => positiveQty(l.pendingQuantity) !== null);
  const errors: Record<string, string> = {};
  const received: Schemas['ReceiptInput']['lines'] = [];
  for (const line of pendingLines) {
    const value = qty[line.id];
    if (!value?.trim()) continue;
    const quantity = positiveQty(value);
    if (!quantity) errors[line.id] = 'Ingresá una cantidad mayor que cero.';
    else if (compareDecimal(quantity, line.pendingQuantity) > 0)
      errors[line.id] = 'La cantidad supera lo pendiente.';
    else received.push({ orderLineId: line.id, quantity });
  }
  const body: Schemas['ReceiptInput'] = {
    locationId,
    deliveryNote: deliveryNote.trim(),
    lines: received,
  };
  // Clave de idempotencia estable por intención: se reutiliza si el envío falla por red/timeout.
  const save = useMutation(async (key: string, b: Schemas['ReceiptInput']) => {
    try {
      return await api.post<{ data: Schemas['ReceiptWriteResult'] }>(
        `/purchase-orders/${order.id}/receipts`, b, { idempotencyKey: key },
      );
    } catch (error) {
      if (error instanceof ApiError && error.status >= 500)
        throw new ApiError(error.status, 'API_UNAVAILABLE', error.message);
      throw error;
    }
  });
  const retry = save.error?.isNetwork;
  const locked = save.pending || retry;
  const ready = !!selectedLocation && !!body.deliveryNote && received.length > 0 && Object.keys(errors).length === 0;

  // Un replay idempotente de una clave vieja puede devolver LegacyReceiptDetail (sin actorName/location).
  // No se usa el cuerpo de la respuesta: onDone() recarga la OC y GET /receipts, sin repetir el POST.
  const submit = async () => {
    const r = await save.run(body);
    if (r) {
      toast.success('Recepción registrada correctamente', { description: 'El stock se actualizó con lo recibido.' });
      setConfirm(false);
      setQty({});
      setDeliveryNote('');
      onDone();
    }
  };

  return (
    <Card title="Registrar recepción">
      <div className="stack">
        <div className="formgrid cmp-receipt-fields">
          {locs.length === 0 ? (
            <div role="alert" className="alert warn">No hay un destino autorizado y activo para esta orden.</div>
          ) : isChief && locs.length === 1 ? (
            <div className="cmp-receipt-location"><span className="small muted">Destino de recepción</span><b>{locs[0].name}</b></div>
          ) : (
            <SelectField label="Ubicación que recibe" value={locationId} onChange={(e) => setLocationId(e.target.value)} disabled={locked} placeholder="Elegí ubicación" options={locs.map((l) => ({ value: l.id, label: `${l.name} (${LOCATION_KIND[l.kind]})` }))} />
          )}
          <TextField label="N.º de remito" value={deliveryNote} maxLength={500} disabled={locked} onChange={(e) => setDeliveryNote(e.target.value)} error={touched && !body.deliveryNote ? 'Ingresá el remito' : undefined} />
        </div>
        {pendingLines.length > 0 && (
          <div className="row">
            <Button
              variant="sec"
              data-testid="receive-all-pending"
              disabled={locked}
              onClick={() => setQty(Object.fromEntries(pendingLines.map((l) => [l.id, l.pendingQuantity.replace('.', ',')])))}
            >
              Recibir todo lo pendiente
            </Button>
          </div>
        )}
        <div>
          {lines.map((l) => {
            const u = lk.unitOf(l.materialId);
            const done = positiveQty(l.pendingQuantity) === null;
            return (
              <div key={l.id} className="cmp-line cmp-receipt-line">
                <div className="nm">
                  <b>{lk.material(l.materialId)?.name ?? 'Material'}</b>
                  <b>Pendiente {formatQty(l.pendingQuantity, u)}</b>
                  <span>Pedido {formatQty(l.quantity, u)} · recibido {formatQty(l.receivedQuantity, u)}</span>
                </div>
                {done ? (
                  <span className="pill ok">Completo</span>
                ) : (
                  <div className="cmp-receipt-entry">
                    <span className="small muted">Cantidad recibida{u && ` (${u})`}</span>
                    <div className="row">
                      <QtyInput label={`Cantidad recibida de ${lk.material(l.materialId)?.name ?? 'material'} (${u})`} value={qty[l.id] ?? ''} invalid={!!errors[l.id]} disabled={locked} onChange={(v) => setQty((current) => ({ ...current, [l.id]: v }))} />
                      <button type="button" className="btn ghost sm" disabled={locked} onClick={() => setQty((current) => ({ ...current, [l.id]: l.pendingQuantity.replace('.', ',') }))}>
                        Todo
                      </button>
                    </div>
                    {errors[l.id] && <span className="cmp-receipt-error" role="alert">{errors[l.id]}</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <ErrorBox error={!confirm ? save.error : null} />
        {retry && !confirm && <div className="note small">La confirmación quedó pendiente. Reintentá para comprobar el resultado de la misma recepción.</div>}
        <Button
          size="lg"
          variant="ok"
          onClick={() => {
            setTouched(true);
            if (ready) setConfirm(true);
          }}
          disabled={!selectedLocation || received.length === 0 || Object.keys(errors).length > 0 || save.pending}
        >
          <PackageCheck /> {retry ? 'Reintentar recepción' : 'Revisar recepción'}
        </Button>
      </div>
      <Confirm open={confirm} title="Confirmar recepción" tone="ok" confirmLabel={save.error?.isNetwork ? 'Reintentar' : 'Confirmar recepción'} pending={save.pending} error={save.error} onClose={() => setConfirm(false)} onConfirm={submit}>
        <div className="stack" style={{ gap: 6 }}>
          <span>
            Remito <b>{body.deliveryNote}</b> · recibe en <b>{lk.locationName(locationId)}</b>
          </span>
          {body.lines.map((b) => {
            const l = lines.find((x) => x.id === b.orderLineId)!;
            return (
              <span key={b.orderLineId}>
                {lk.material(l.materialId)?.name}: <b>{formatQty(b.quantity, lk.unitOf(l.materialId))}</b>
              </span>
            );
          })}
          <span className="small muted">El stock de la ubicación se actualiza al confirmar.</span>
        </div>
      </Confirm>
    </Card>
  );
}

export function ReceiptHistory({ order, lk }: { order: VisibleOrder; lk: ReturnType<typeof useLookups> }) {
  const r = usePaged<Receipt>(`/purchase-orders/${order.id}/receipts`,{},50);
  const lines = order.lines as Line[];
  return (
    <Card title="Entregas recibidas">
      <details><summary>Seleccionar y exportar recepciones de esta OC</summary><DataTable rows={r.rows} rowKey={rc=>rc.id} collection={{resource:'receipts',filters:{orderId:order.id},total:r.pagination?.total,reload:r.reload}} columns={[{key:'note',header:'Remito',render:rc=>rc.deliveryNote??'Sin remito'},{key:'date',header:'Fecha',render:rc=>formatDateTime(rc.createdAt)},{key:'actor',header:'Registrado por',render:rc=>rc.actorName??'Usuario'},{key:'lines',header:'Materiales',render:rc=>rc.lines.map(l=>`${l.materialName??'Renglón'}: ${formatQty(l.quantity,l.unit)}`).join('; ')}]} mobile={rc=><div><b>{rc.deliveryNote??'Sin remito'}</b><p>{formatDateTime(rc.createdAt)}</p></div>}/></details>
      {r.loading && !r.data ? (
        <Loading />
      ) : r.error ? (
        <ErrorBox error={r.error} onRetry={r.reload} />
      ) : !r.data?.data.length ? (
        <div className="muted small">Todavía no hay recepciones.</div>
      ) : (
        <ol className="cmp-tl" data-testid="receipt-history">
          {r.data.data.map((rc) => (
            <li key={rc.id} data-testid="receipt-item">
              <i aria-hidden style={{ background: 'var(--ok)' }} />
              <div>
                <b>
                  Remito {rc.deliveryNote ?? '—'} · {rc.location ? `${rc.location.name} (${LOCATION_KIND[rc.location.kind]})` : lk.locationName(rc.locationId)}
                </b>
                <span>
                  {formatDateTime(rc.createdAt)} · {rc.actorName ?? 'Usuario'}
                </span>
                {rc.lines.map((l) => {
                  const ol = lines.find((x) => x.id === l.orderLineId);
                  return (
                    <span key={l.id} style={{ display: 'block' }}>
                      {ol ? lk.material(ol.materialId)?.name : 'Renglón'}: {formatQty(l.quantity, ol ? lk.unitOf(ol.materialId) : '')}
                    </span>
                  );
                })}
              </div>
            </li>
          ))}
        </ol>
      )}
      <PagerBar pagination={r.pagination} page={r.page} setPage={r.setPage}/>
    </Card>
  );
}
