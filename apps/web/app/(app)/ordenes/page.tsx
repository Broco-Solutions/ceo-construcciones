'use client';
import { useAppRouter } from '@/lib/navigation';
import Link from 'next/link';
import { Suspense, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Page, RequirePerm } from '@/components/shell';
import { Button, Card, DataTable, Empty, ErrorBox, Loading, PagerBar, SelectField, Tabs, TextField, type Column } from '@/components/ui';
import { useApi, usePaged } from '@/lib/hooks';
import type { Page as ApiPage } from '@/lib/api';
import { HistoricalOrders } from '@/components/compras/HistoricalOrders';
import { useSession } from '@/lib/session';
import { formatDateTime } from '@/lib/format';
import { LookupGate, ORDER_STATUS, StatusPill, useLookups, type OrderStatus, type VisibleOrder } from '@/components/compras/common';

type OrderTab = 'operativas' | 'historicas';
const orderTabs: { key: OrderTab; label: string }[] = [
  { key: 'operativas', label: 'Operativas' },
  { key: 'historicas', label: 'Históricas' },
];

function OtherOrderMatch({ tab, number, onOpen }: { tab: OrderTab; number: number; onOpen: () => void }) {
  const label = tab === 'historicas' ? 'Históricas' : 'Operativas';
  const result = useApi<ApiPage<{ id: string }>>(
    tab === 'historicas' ? '/historical-purchase-orders' : '/purchase-orders',
    { number, pageSize: 1 },
  );
  if (result.loading) return <p className="bd small muted" role="status">Buscando en {label}…</p>;
  if (result.error) return <div className="bd"><ErrorBox error={result.error} onRetry={result.reload} /></div>;
  if (!result.data?.pagination.total) return null;

  return <div className="bd small"><Button variant="sec" size="sm" onClick={onOpen}>Ver coincidencia en {label}</Button></div>;
}

function parseOrderNumber(value: string) {
  const match = /^(?:OC-)?(\d+)$/i.exec(value.trim());
  const number = Number(match?.[1]);
  return number > 0 && number <= 2147483647 ? number : undefined;
}

function Ordenes() {
  const sp = useSearchParams();
  const router = useAppRouter();
  const { can } = useSession();
  const eco = can('readEconomic');
  const tab: OrderTab = eco && sp.get('tab') === 'historicas' ? 'historicas' : 'operativas';
  const exactMatch = sp.get('match') === '1';
  const number = parseOrderNumber(sp.get('number') ?? '');
  const [numberInput, setNumberInput] = useState(sp.get('number') ?? '');
  const [numberError, setNumberError] = useState('');
  const lk = useLookups({ suppliers: true });
  const [workId, setWorkId] = useState(exactMatch ? '' : sp.get('workId') ?? '');
  const [supplierId, setSupplierId] = useState('');
  const [status, setStatus] = useState<OrderStatus | ''>(exactMatch ? '' : (sp.get('status') as OrderStatus | null) ?? '');
  const [destinationId, setDestinationId] = useState(exactMatch ? '' : sp.get('destinationId') ?? '');
  // Vínculos desde pedido/cotización (p. ej. advertencia de OC existentes).
  const requestId = sp.get('requestId') ?? '';
  const quotationId = sp.get('quotationId') ?? '';
  function updateView(nextTab: OrderTab, searchNumber: number | undefined, match = false) {
    const url = new URL(window.location.href);
    if (nextTab === 'historicas') url.searchParams.set('tab', 'historicas');
    else url.searchParams.delete('tab');
    if (match) url.searchParams.set('match', '1');
    else url.searchParams.delete('match');
    if (searchNumber) url.searchParams.set('number', String(searchNumber));
    else url.searchParams.delete('number');
    window.history.replaceState(null, '', url);
  }

  function searchNumber(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseOrderNumber(numberInput);
    if (numberInput.trim() && !parsed) {
      setNumberError('Ingresá un número de OC válido, por ejemplo 1234 u OC-1234.');
      return;
    }
    setNumberError('');
    updateView(tab, parsed);
  }

  // Todos los filtros se aplican en el servidor antes de paginar; pagination.total es el total filtrado.
  const filters = exactMatch ? { number } : {
    number,
    workId: workId || undefined,
    supplierId: (eco && supplierId) || undefined,
    status: status || undefined,
    destinationId: destinationId || undefined,
    requestId: requestId || undefined,
    quotationId: quotationId || undefined,
  };
  const list = usePaged<VisibleOrder>(tab === 'operativas' ? '/purchase-orders' : null, filters);
  const rows = list.rows;
  const otherTab = tab === 'historicas' ? 'operativas' : 'historicas';

  const cols: Column<VisibleOrder>[] = [
    { key: 'n', header: 'N.º', render: (o) => <span className="mono" style={{ whiteSpace: 'nowrap' }}>OC-{o.number}</span> },
    { key: 'w', header: 'Obra', render: (o) => lk.workName(o.workId) },
    ...(eco ? [{ key: 'p', header: 'Proveedor', render: (o: VisibleOrder) => ('supplierId' in o ? lk.supplierName(o.supplierId) : '—') }] : []),
    { key: 'd', header: 'Destino', render: (o) => lk.locationName(o.destinationId), hideMobile: true },
    { key: 'f', header: 'Creada', render: (o) => formatDateTime(o.createdAt) },
    { key: 's', header: 'Estado', render: (o) => <StatusPill map={ORDER_STATUS} value={o.status} /> },
  ];

  return (
    <Page
      title="Órdenes de compra"
      crumb="Compras"
      actions={
        can('processPurchases') && (
          <Link className="btn" href="/ordenes/nueva">
            <Plus size={16} /> Nueva OC
          </Link>
        )
      }
    >
      <Card bodyClass="">
        {eco && <Tabs tabs={orderTabs} value={tab} onChange={(nextTab) => updateView(nextTab, number)} />}
        <form className="filters" onSubmit={searchNumber}>
          <TextField
            label="Número de OC"
            type="search"
            value={numberInput}
            onChange={(event) => { setNumberInput(event.target.value); setNumberError(''); }}
            placeholder="Ej. OC-1234"
            error={numberError}
          />
          <Button type="submit" variant="sec">Buscar</Button>
          {number && <Button variant="ghost" onClick={() => {
            setNumberInput('');
            setNumberError('');
            updateView(tab, undefined);
          }}>Limpiar número</Button>}
        </form>
        {eco && number && (
          <OtherOrderMatch key={`${otherTab}-${number}`} tab={otherTab} number={number} onOpen={() => {
            if (otherTab === 'operativas') {
              setWorkId('');
              setSupplierId('');
              setStatus('');
              setDestinationId('');
            }
            updateView(otherTab, number, true);
          }} />
        )}
      </Card>
      {tab === 'historicas' ? <HistoricalOrders exactMatch={exactMatch} number={number} /> : <LookupGate lk={lk}>
        <Card bodyClass="">
          <div className="filters">
            <SelectField entity="works" label="Obra" value={workId} onChange={(e) => { setWorkId(e.target.value); if (exactMatch) updateView(tab, number); }} placeholder="Todas" options={lk.works.rows.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
            {eco && <SelectField entity="suppliers" label="Proveedor" value={supplierId} onChange={(e) => { setSupplierId(e.target.value); if (exactMatch) updateView(tab, number); }} placeholder="Todos" options={lk.suppliers.rows.map((s) => ({ value: s.id, label: s.name }))} />}
            <SelectField label="Destino" value={destinationId} onChange={(e) => { setDestinationId(e.target.value); if (exactMatch) updateView(tab, number); }} placeholder="Todos" options={lk.locations.rows.map((l) => ({ value: l.id, label: lk.locationName(l.id) }))} data-testid="oc-filter-destination" />
            <SelectField label="Estado" value={status} onChange={(e) => { setStatus(e.target.value as OrderStatus | ''); if (exactMatch) updateView(tab, number); }} placeholder="Todos" options={Object.entries(ORDER_STATUS).map(([k, [l]]) => ({ value: k, label: l }))} data-testid="oc-filter-status" />
          </div>
          {!exactMatch && (requestId || quotationId) && (
            <div className="bd small" data-testid="oc-filter-link">
              Mostrando órdenes {requestId ? <>del <Link href={`/pedidos/${requestId}`}>pedido</Link></> : null}
              {requestId && quotationId ? ' y ' : ''}
              {quotationId ? 'de la cotización seleccionada' : ''} · <Link href="/ordenes">Ver todas</Link>
            </div>
          )}
          {list.pagination && <div className="bd small muted" data-testid="list-total">{list.pagination.total} órdenes</div>}
          {list.error ? (
            <div className="bd"><ErrorBox error={list.error} onRetry={list.reload} /></div>
          ) : list.loading && !list.data ? (
            <Loading />
          ) : (
            <DataTable collection={{resource:"purchase-orders", filters, total:list.pagination?.total, reload:list.reload}}
              rows={rows}
              rowKey={(o) => o.id}
              onRowClick={(o) => router.push(`/ordenes/${o.id}`)}
              empty={<Empty title="Sin órdenes de compra" />}
              columns={cols}
              mobile={(o) => (
                <div className="stack" style={{ gap: 4 }}>
                  <div className="row">
                    <b style={{ flex: 1 }}>OC-{o.number}</b>
                    <StatusPill map={ORDER_STATUS} value={o.status} />
                  </div>
                  <span className="small">{lk.workName(o.workId)}</span>
                  {eco && 'supplierId' in o && <span className="small">{lk.supplierName(o.supplierId)}</span>}
                  <span className="small muted">Destino: {lk.locationName(o.destinationId)}</span>
                </div>
              )}
            />
          )}
          <PagerBar pagination={list.pagination} page={list.page} setPage={list.setPage} />
        </Card>
      </LookupGate>}
    </Page>
  );
}

export default function OrdenesPage() {
  const { can } = useSession();
  return (
    <RequirePerm ok={can('readOrders')}>
      <Suspense fallback={<Loading />}>
        <Ordenes />
      </Suspense>
    </RequirePerm>
  );
}
