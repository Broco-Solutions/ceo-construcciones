'use client';

import { useState } from 'react';
import { useAppRouter } from '@/lib/navigation';
import type { Schemas } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { usePaged } from '@/lib/hooks';
import { Card, DataTable, Empty, ErrorBox, Loading, PagerBar, Pill, TextField, type Column } from '@/components/ui';

export function HistoricalOrderStatus() {
  return <Pill tone="blue">Recibida · Histórica</Pill>;
}

type HistoricalOrder = Schemas['HistoricalOrderListItem'];
const columns: Column<HistoricalOrder>[] = [
  { key: 'number', header: 'N.º', render: (order) => <span className="mono">OC-{order.number}</span> },
  { key: 'supplier', header: 'Proveedor', render: (order) => order.supplierName.trim() ? order.supplierName : 'No informado' },
  { key: 'work', header: 'Obra', render: (order) => order.workName.trim() ? order.workName : 'No informado' },
  { key: 'recorded', header: 'Registrada', render: (order) => formatDateTime(order.recordedAt) },
  { key: 'status', header: 'Estado', render: () => <HistoricalOrderStatus /> },
];

export function HistoricalOrders({ number, exactMatch }: { number?: number; exactMatch?: boolean }) {
  return <HistoricalOrderList key={exactMatch ? `match-${number}` : 'filters'} number={number} />;
}

function HistoricalOrderList({ number }: { number?: number }) {
  const router = useAppRouter();
  const [supplierName, setSupplierName] = useState('');
  const [workName, setWorkName] = useState('');
  const list = usePaged<HistoricalOrder>('/historical-purchase-orders', {
    number,
    supplierName: supplierName || undefined,
    workName: workName || undefined,
  });

  const total = list.pagination?.total ?? 0;

  return (
    <Card bodyClass="">
      <div className="filters">
        <TextField label="Proveedor histórico" type="search" maxLength={200} value={supplierName} onChange={(e) => setSupplierName(e.target.value)} />
        <TextField label="Obra histórica" type="search" maxLength={200} value={workName} onChange={(e) => setWorkName(e.target.value)} />
      </div>
      {list.error ? (
        <div className="bd"><ErrorBox error={list.error} onRetry={list.reload} /></div>
      ) : list.loading ? (
        <Loading />
      ) : (
        <>
          <div className="bd small muted" role="status">{total} {total === 1 ? 'orden histórica' : 'órdenes históricas'}</div>
          <DataTable
            rows={list.rows}
            rowKey={(order) => order.id}
            onRowClick={(order) => router.push(`/ordenes/historicas/${order.id}`)}
            columns={columns}
            empty={<Empty title="Sin órdenes históricas" />}
            mobile={(order) => (
              <div className="stack" style={{ gap: 4 }}>
                <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                  <b>OC-{order.number}</b>
                  <HistoricalOrderStatus />
                </div>
                <span className="small">Proveedor {order.supplierName.trim() ? order.supplierName : 'No informado'}</span>
                <span className="small">Obra {order.workName.trim() ? order.workName : 'No informado'}</span>
                <span className="small muted">Registrada el {formatDateTime(order.recordedAt)}</span>
              </div>
            )}
          />
        </>
      )}
      {!list.error && <PagerBar pagination={list.pagination} page={list.page} setPage={list.setPage} />}
    </Card>
  );
}
