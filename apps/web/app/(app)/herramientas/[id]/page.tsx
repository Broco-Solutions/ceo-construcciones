'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { InvNav, locLabel } from '@/components/inventario/common';
import { Page } from '@/components/shell';
import { Button, Card, Empty, ErrorBox, Loading, Modal, PagerBar, Pill, SelectField, TextArea, TextField } from '@/components/ui';
import { api, type Schemas } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useAll, useApi, useMutation, usePaged } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { conditionLabel, conditionOptions } from '../tool-fields';

type Tool = Schemas['ToolDetail'];
type Entry = Schemas['ToolHistoryEntry'];
type Movement = Schemas['ToolMovementInput'];

const eventLabel: Record<Entry['type'], string> = {
  CREATE: 'Alta',
  DELIVERY: 'Entrega',
  RETURN: 'Devolución',
  TRANSFER: 'Traslado',
  CONDITION_CHANGE: 'Cambio de condición',
};

function StateFields({ state, current = false }: { state: Schemas['ToolState']; current?: boolean }) {
  const suffix = current ? ' actual' : '';
  return (
    <div className="dl">
      <div><small>Ubicación{suffix}</small><span>{locLabel(state.location)}</span></div>
      <div><small>Responsable{suffix}</small><span>{state.custodian ?? 'Sin asignar'}</span></div>
      <div><small>Condición{suffix}</small><Pill tone={state.condition === 'BUENA' ? 'ok' : 'bad'}>{conditionLabel[state.condition]}</Pill></div>
    </div>
  );
}

function MovementForm({ tool, onClose, onSaved, onRefresh }: {
  tool: Tool;
  onClose: () => void;
  onSaved: () => void;
  onRefresh: () => void;
}) {
  const locations = useAll<Schemas['VisibleLocation']>('/locations', { active: true });
  const [locationId, setLocationId] = useState(tool.locationId);
  const [responsible, setResponsible] = useState(tool.custodian ?? '');
  const [condition, setCondition] = useState(tool.condition);
  const move = useMutation((key, input: Movement) =>
    api.post<{ data: Tool }>(`/tools/${tool.id}/movements`, input, { idempotencyKey: key }));
  const targets = [tool.location, ...locations.rows.filter((location) => location.id !== tool.locationId)];
  const destination = targets.find((location) => location.id === locationId);
  const custodian = responsible.trim() || null;
  const locationChanged = locationId !== tool.locationId;
  const custodianChanged = custodian !== tool.custodian;
  const changed = locationChanged || custodianChanged || condition !== tool.condition;
  const stale = move.error?.code === 'STALE_TOOL';
  const disabled = stale || !changed || !destination;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || move.pending) return;
    const fields = new FormData(event.currentTarget);
    const observation = String(fields.get('observation') ?? '').trim() || undefined;
    const common = { expectedVersion: tool.version, condition, observation };
    let input: Movement;
    if (!locationChanged && !custodianChanged) {
      input = { ...common, type: 'CONDITION_CHANGE' };
    } else if (custodianChanged) {
      input = custodian === null ? { ...common, type: 'RETURN', locationId, custodian }
        : { ...common, type: 'DELIVERY', locationId, custodian };
    } else {
      input = { ...common, type: 'TRANSFER', locationId, custodian };
    }
    if (await move.run(input)) onSaved();
  }

  function close() {
    if (!move.pending) onClose();
  }

  return (
    <div style={{ overflowWrap: 'anywhere' }}>
      <Modal open onClose={close} title={`Registrar movimiento — ${tool.name}`} footer={<>
        <Button variant="sec" disabled={move.pending} onClick={close}>Cancelar</Button>
        {stale
          ? <Button onClick={onRefresh}>Actualizar ficha</Button>
          : <Button form="tool-movement" type="submit" loading={move.pending} disabled={disabled}>Registrar movimiento</Button>}
      </>}>
        <form id="tool-movement" className="stack" onSubmit={submit}>
          <Card title="Estado actual — De dónde sale">
            <StateFields state={tool} current />
          </Card>
          <Card title="Nuevo estado — A dónde pasa">
            <div className="stack">
              <ErrorBox error={locations.error} onRetry={locations.reload} />
              <SelectField label="Nueva ubicación" value={locationId} onChange={(event) => setLocationId(event.target.value)}
                options={targets.map((location) => ({ value: location.id, label: locLabel(location) }))} />
              <TextField label="Nuevo responsable" maxLength={200} value={responsible}
                onChange={(event) => setResponsible(event.target.value)}
                hint="Dejalo vacío para que la herramienta quede sin asignar." />
              <SelectField label="Nueva condición" options={conditionOptions} value={condition}
                onChange={(event) => setCondition(event.target.value as Tool['condition'])} />
              <TextArea label="Observación" name="observation" maxLength={1000} rows={2} />
            </div>
          </Card>
          <Card title="Movimiento a registrar">
            <div className="stack small">
              <div className="dl">
                <div>
                  <strong>Sale de</strong>
                  <div>Ubicación: {locLabel(tool.location)}</div>
                  <div>Responsable actual: {tool.custodian ?? 'Sin asignar'}</div>
                </div>
                <div>
                  <strong>Pasa a</strong>
                  <div>Ubicación: {locLabel(destination)}</div>
                  <div>Nuevo responsable: {custodian ?? 'Sin asignar'}</div>
                </div>
              </div>
              <div>Condición: {conditionLabel[tool.condition]} → {conditionLabel[condition]}</div>
            </div>
          </Card>
          {!changed && <div className="hint">Modificá al menos un dato para registrar el movimiento.</div>}
          <ErrorBox error={move.error} />
        </form>
      </Modal>
    </div>
  );
}

function ToolRecord({ tool, manage, reload }: { tool: Tool; manage: boolean; reload: () => void }) {
  const [movementOpen, setMovementOpen] = useState(false);
  const history = usePaged<Entry>(`/tools/${tool.id}/history`, undefined, 20);

  function refresh() {
    setMovementOpen(false);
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
          <Button variant="sec" onClick={() => setMovementOpen(true)}>Registrar movimiento</Button>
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
    {movementOpen && <MovementForm tool={tool} onClose={() => setMovementOpen(false)} onSaved={refresh} onRefresh={refresh} />}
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
