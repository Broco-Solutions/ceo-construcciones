'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { InvNav, LocationSelect, locLabel } from '@/components/inventario/common';
import { Page } from '@/components/shell';
import { Button, Card, Empty, ErrorBox, Loading, Modal, PagerBar, Pill, TextArea, TextField } from '@/components/ui';
import { api, type Schemas } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useAll, useApi, useMutation, usePaged } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { ConditionField, conditionLabel } from '../tool-fields';

type Tool = Schemas['ToolDetail'];
type Entry = Schemas['ToolHistoryEntry'];
type Movement = Schemas['ToolMovementInput'];
type Operation = Movement['type'];

const actionLabel: Record<Operation, string> = {
  DELIVERY: 'Entregar',
  RETURN: 'Devolver',
  TRANSFER: 'Trasladar',
  CONDITION_CHANGE: 'Cambiar condición',
};

const eventLabel: Record<Entry['type'], string> = {
  CREATE: 'Alta',
  DELIVERY: 'Entrega',
  RETURN: 'Devolución',
  TRANSFER: 'Traslado',
  CONDITION_CHANGE: 'Cambio de condición',
};

function StateFields({ state }: { state: Schemas['ToolState'] }) {
  return (
    <div className="dl">
      <div><small>Ubicación</small><span>{locLabel(state.location)}</span></div>
      <div><small>Responsable</small><span>{state.custodian ?? 'Sin asignar'}</span></div>
      <div><small>Condición</small><Pill tone={state.condition === 'BUENA' ? 'ok' : 'bad'}>{conditionLabel[state.condition]}</Pill></div>
    </div>
  );
}

function MovementForm({ tool, type, onClose, onSaved, onRefresh }: {
  tool: Tool;
  type: Operation;
  onClose: () => void;
  onSaved: () => void;
  onRefresh: () => void;
}) {
  const changesLocation = type !== 'CONDITION_CHANGE';
  const locations = useAll<Schemas['VisibleLocation']>(changesLocation ? '/locations' : null, { active: true });
  const [locationId, setLocationId] = useState(type === 'DELIVERY' ? tool.locationId : '');
  const [condition, setCondition] = useState(tool.condition);
  const move = useMutation((key, input: Movement) =>
    api.post<{ data: Tool }>(`/tools/${tool.id}/movements`, input, { idempotencyKey: key }));
  const targets = locations.rows.filter((location) => type === 'DELIVERY' || location.id !== tool.locationId);
  const stale = move.error?.code === 'STALE_TOOL';
  const disabled = stale || (changesLocation
    ? locations.loading || !!locations.error || !targets.some((location) => location.id === locationId)
    : tool.condition === condition);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const fields = new FormData(event.currentTarget);
    const custodian = String(fields.get('custodian') ?? '').trim();
    const observation = String(fields.get('observation') ?? '').trim() || undefined;
    const common = { expectedVersion: tool.version, condition, observation };
    const input: Movement = type === 'CONDITION_CHANGE' ? { ...common, type }
      : type === 'DELIVERY' ? { ...common, type, locationId, custodian }
      : { ...common, type, locationId, custodian: custodian || null };
    if (await move.run(input)) onSaved();
  }

  function close() {
    if (!move.pending) onClose();
  }

  return (
    <Modal open onClose={close} title={actionLabel[type]} footer={<>
      <Button variant="sec" disabled={move.pending} onClick={close}>Cancelar</Button>
      {stale
        ? <Button onClick={onRefresh}>Actualizar ficha</Button>
        : <Button form="tool-movement" type="submit" loading={move.pending} disabled={disabled}>Registrar movimiento</Button>}
    </>}>
      <form id="tool-movement" className="stack" onSubmit={submit}>
        {changesLocation && <>
          <ErrorBox error={locations.error} onRetry={locations.reload} />
          <LocationSelect label="Ubicación de destino" locations={targets} value={locationId} onChange={setLocationId} required />
          <TextField label="Responsable" name="custodian" maxLength={200} required={type === 'DELIVERY'}
            defaultValue={type === 'RETURN' ? '' : tool.custodian ?? ''}
            hint={type === 'DELIVERY' ? undefined : 'Dejalo vacío para que la herramienta quede sin asignar.'} />
        </>}
        <ConditionField value={condition} onChange={setCondition} />
        <TextArea label="Observación" name="observation" maxLength={1000} rows={2} />
        <ErrorBox error={move.error} />
      </form>
    </Modal>
  );
}

function ToolRecord({ tool, manage, reload }: { tool: Tool; manage: boolean; reload: () => void }) {
  const [operation, setOperation] = useState<Operation | null>(null);
  const history = usePaged<Entry>(`/tools/${tool.id}/history`, undefined, 20);

  function refresh() {
    setOperation(null);
    reload();
  }

  return <>
    <Card title={<span style={{ overflowWrap: 'anywhere' }}>{tool.name}</span>}>
      <div className="stack" style={{ overflowWrap: 'anywhere' }}>
        <StateFields state={tool} />
        <div className="dl">
          <div><small>Marca o modelo</small><span>{tool.brandModel ?? '—'}</span></div>
          <div><small>Número de serie</small><span>{tool.serialNumber ?? '—'}</span></div>
          <div><small>Fecha de alta</small><span>{formatDateTime(tool.createdAt)}</span></div>
          <div><small>Última modificación</small><span>{formatDateTime(tool.updatedAt)}</span></div>
          {tool.notes && <div><small>Observaciones</small><span>{tool.notes}</span></div>}
        </div>
        {manage && <div className="row">
          {(Object.keys(actionLabel) as Operation[]).map((type) => (
            <Button key={type} variant="sec" onClick={() => setOperation(type)}>{actionLabel[type]}</Button>
          ))}
        </div>}
      </div>
    </Card>
    <Card title="Historial de movimientos">
      {history.error ? <ErrorBox error={history.error} onRetry={history.reload} />
        : history.loading || !history.data ? <Loading />
        : history.rows.length === 0 ? <Empty title="Sin movimientos para mostrar" />
        : <>
          <div className="stack" style={{ overflowWrap: 'anywhere' }}>
            {history.rows.map((entry) => (
              <Card key={entry.id} title={eventLabel[entry.type]}>
                <div className="stack">
                  <div className="small muted">
                    {formatDateTime(entry.createdAt)} · {entry.actorName ?? 'Usuario'}
                  </div>
                  {entry.before && <div><strong>Antes</strong><StateFields state={entry.before} /></div>}
                  <div><strong>Después</strong><StateFields state={entry.after} /></div>
                  {entry.after.observation && <div>{entry.after.observation}</div>}
                </div>
              </Card>
            ))}
          </div>
          <PagerBar pagination={history.pagination} page={history.page} setPage={history.setPage} />
        </>}
    </Card>
    {operation && <MovementForm tool={tool} type={operation} onClose={() => setOperation(null)} onSaved={refresh} onRefresh={refresh} />}
  </>;
}

export default function ToolDetailPage() {
  const { id } = useParams<{ id: string }>();
  const session = useSession();
  const read = session.can('readTools');
  const detail = useApi<{ data: Tool }>(read ? `/tools/${encodeURIComponent(id)}` : null);
  const tool = detail.data?.data.id === id && !detail.error ? detail.data.data : undefined;

  return (
    <Page title={tool?.code ?? 'Herramienta'} crumb={<Link href="/herramientas">Herramientas</Link>}>
      {session.loading ? <Loading /> : !read ? <Empty title="Acceso restringido" /> : <>
        <InvNav />
        {detail.error ? <ErrorBox error={detail.error} onRetry={detail.reload} />
          : detail.loading || !tool ? <Loading />
          : <ToolRecord key={tool.id} tool={tool} manage={session.can('manageStock')} reload={detail.reload} />}
      </>}
    </Page>
  );
}
