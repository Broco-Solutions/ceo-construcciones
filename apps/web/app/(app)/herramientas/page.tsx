'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { InvNav, LocationSelect, locLabel } from '@/components/inventario/common';
import { Page } from '@/components/shell';
import {
  Button, Card, DataTable, Empty, ErrorBox, Loading, Modal, PagerBar,
  Pill, SelectField, TextArea, TextField, type Column,
} from '@/components/ui';
import { api, type Schemas } from '@/lib/api';
import { useAll, useMutation, usePaged } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { ConditionField, conditionLabel, conditionOptions } from './tool-fields';

type Tool = Schemas['ToolDetail'];
type Location = Schemas['VisibleLocation'];
type CreateInput = Schemas['ToolCreateInput'];

const columns: Column<Tool>[] = [
  { key: 'code', header: 'Código', render: (tool) => <Link href={`/herramientas/${tool.id}`}>{tool.code}</Link> },
  { key: 'name', header: 'Herramienta', render: (tool) => <span style={{ overflowWrap: 'anywhere' }}>{tool.name}</span> },
  { key: 'location', header: 'Ubicación', render: (tool) => <span style={{ overflowWrap: 'anywhere' }}>{locLabel(tool.location)}</span> },
  { key: 'custodian', header: 'Responsable', render: (tool) => <span style={{ overflowWrap: 'anywhere' }}>{tool.custodian ?? 'Sin asignar'}</span> },
  { key: 'condition', header: 'Condición', render: (tool) => conditionLabel[tool.condition] },
];

function CreateTool({ locations, onClose }: { locations: Location[]; onClose: () => void }) {
  const router = useRouter();
  const [locationId, setLocationId] = useState('');
  const [condition, setCondition] = useState<Schemas['ToolCondition']>('BUENA');
  const create = useMutation((key, input: CreateInput) =>
    api.post<{ data: Tool }>('/tools', input, { idempotencyKey: key }));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!locationId) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? '').trim();
    const result = await create.run({
      name: value('name'),
      brandModel: value('brandModel') || undefined,
      serialNumber: value('serialNumber') || undefined,
      custodian: value('custodian') || undefined,
      notes: value('notes') || undefined,
      condition,
      locationId,
    });
    if (result) router.push(`/herramientas/${result.data.id}`);
  }

  function close() {
    if (!create.pending) onClose();
  }

  return (
    <Modal open onClose={close} title="Nueva herramienta" footer={<>
      <Button variant="sec" disabled={create.pending} onClick={close}>Cancelar</Button>
      <Button form="create-tool" type="submit" loading={create.pending} disabled={!locationId}>Registrar herramienta</Button>
    </>}>
      <form id="create-tool" className="stack" onSubmit={submit}>
        <TextField label="Nombre" name="name" maxLength={200} required />
        <TextField label="Marca o modelo" name="brandModel" maxLength={200} />
        <TextField label="Número de serie" name="serialNumber" maxLength={100} />
        <LocationSelect label="Ubicación inicial" locations={locations} value={locationId} onChange={setLocationId} required />
        <TextField label="Responsable" name="custodian" maxLength={200} />
        <ConditionField value={condition} onChange={setCondition} />
        <TextArea label="Observaciones" name="notes" maxLength={1000} rows={2} />
        <ErrorBox error={create.error} />
      </form>
    </Modal>
  );
}

export default function ToolsPage() {
  const session = useSession();
  const read = session.can('readTools');
  const manage = session.can('manageStock');
  const [search, setSearch] = useState('');
  const [condition, setCondition] = useState('');
  const [locationId, setLocationId] = useState('');
  const [creating, setCreating] = useState(false);
  const tools = usePaged<Tool>(read ? '/tools' : null, { search: search.trim(), condition, locationId });
  const locations = useAll<Location>(read ? '/locations' : null);
  const canCreate = manage && !!tools.data && !tools.error && !locations.loading && !locations.error;

  return (
    <Page title="Herramientas" crumb="Inventario" actions={canCreate &&
      <Button onClick={() => setCreating(true)}>Nueva herramienta</Button>
    }>
      {session.loading ? <Loading /> : !read ? <Empty title="Acceso restringido" /> : <>
        <InvNav />
        {tools.error ? <ErrorBox error={tools.error} onRetry={tools.reload} /> : (
          <Card>
            <div className="filters">
              <TextField label="Buscar por nombre o código" value={search} maxLength={200} onChange={(event) => setSearch(event.target.value)} />
              <LocationSelect label="Ubicación" locations={manage ? locations.rows : locations.rows.filter((location) => location.kind === 'WORK')}
                value={locationId} onChange={setLocationId} placeholder="Todas" allowInactive />
              <SelectField label="Condición" options={[{ value: '', label: 'Todas' }, ...conditionOptions]}
                value={condition} onChange={(event) => setCondition(event.target.value)} />
            </div>
            <ErrorBox error={locations.error} onRetry={locations.reload} />
            {tools.loading || !tools.data ? <Loading /> : <>
              <DataTable rows={tools.rows} columns={columns} rowKey={(tool) => tool.id}
                empty={<Empty title="Sin herramientas para mostrar" />}
                mobile={(tool) => (
                  <div className="stack" style={{ gap: 6, overflowWrap: 'anywhere' }}>
                    <Link href={`/herramientas/${tool.id}`}><b>{tool.name}</b> · {tool.code}</Link>
                    <div>{locLabel(tool.location)}</div>
                    <div>Responsable · {tool.custodian ?? 'Sin asignar'}</div>
                    <div><Pill tone={tool.condition === 'BUENA' ? 'ok' : 'bad'}>{conditionLabel[tool.condition]}</Pill></div>
                  </div>
                )} />
              <PagerBar pagination={tools.pagination} page={tools.page} setPage={tools.setPage} />
            </>}
          </Card>
        )}
        {creating && canCreate && <CreateTool locations={locations.rows} onClose={() => setCreating(false)} />}
      </>}
    </Page>
  );
}
