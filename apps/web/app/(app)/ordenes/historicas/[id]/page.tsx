'use client';

import { OrderInvoices } from '@/components/compras/OrderInvoices';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { HistoricalOrderStatus } from '@/components/compras/HistoricalOrders';
import { Page, RequirePerm } from '@/components/shell';
import { Card, DataTable, DefList, Empty, ErrorBox, Loading, type Column } from '@/components/ui';
import type { Schemas } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useApi } from '@/lib/hooks';
import { useSession } from '@/lib/session';

type Line = Schemas['HistoricalOrderLine'] & { key: number };
const originalText = (value: string) => <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{value}</span>;
const columns: Column<Line>[] = [
  { key: 'desc', header: 'Descripción', render: (line) => originalText(line.desc) },
  { key: 'cant', header: 'Cantidad original', render: (line) => originalText(line.cant) },
  { key: 'unit', header: 'Unidad original', render: (line) => originalText(line.unit) },
];

function HistoricalOrderDetail() {
  const { can } = useSession();
  const { id } = useParams<{ id: string }>();
  const result = useApi<{ data: Schemas['HistoricalOrderDetail'] }>(`/historical-purchase-orders/${encodeURIComponent(id)}`);
  const crumb = <Link href="/ordenes?tab=historicas">Volver a órdenes históricas</Link>;
  if (result.error) return <Page title="Orden histórica" crumb={crumb}><ErrorBox error={result.error} onRetry={result.reload} /></Page>;
  if (!result.data) return <Page title="Orden histórica" crumb={crumb}><Loading /></Page>;

  const order = result.data.data;
  return (
    <Page title={`OC-${order.number}`} crumb={crumb} actions={<HistoricalOrderStatus />}>
      <div className="alert">Orden incorporada desde CEO Obras como histórico cerrado. No representa una recepción registrada en este sistema.</div>
      <Card title="Datos de la orden">
        <DefList items={[
          ['Proveedor', order.supplierName.trim() ? originalText(order.supplierName) : 'No informado'],
          ['Obra', order.workName.trim() ? originalText(order.workName) : 'No informado'],
          ['Fecha de registro original', formatDateTime(order.recordedAt)],
          ['Fecha indicada en origen', order.originalDate || 'No informada'],
          ['Fecha real de entrega', order.actualDeliveryDate || 'No informada'],
          ['Estado en origen', order.originalStatus || 'No informado'],
          ['Responsable', order.responsible || 'No informado'],
          ['Rubro', order.category || 'No informado'],
          ['Fecha de importación', formatDateTime(order.importedAt)],
          ...(order.comment ? [['Comentario', originalText(order.comment)] as [string, React.ReactNode]] : []),
          ...(order.notes ? [['Notas', originalText(order.notes)] as [string, React.ReactNode]] : []),
        ]} />
      </Card>
      {order.internalNotes.length > 0 && (
        <Card title="Notas internas">
          <ul className="stack">
            {order.internalNotes.map((note, index) => <li key={index}>{originalText(note.txt)}</li>)}
          </ul>
        </Card>
      )}
      <Card title="Materiales" bodyClass="">
        <DataTable
          rows={order.lines.map((line, key) => ({ ...line, key }))}
          rowKey={(line) => String(line.key)}
          columns={columns}
          empty={<Empty title="Esta orden no contiene renglones de materiales en el registro original." />}
          mobile={(line) => (
            <DefList items={[
              ['Descripción', originalText(line.desc)],
              ['Cantidad original', originalText(line.cant)],
              ['Unidad original', originalText(line.unit)],
            ]} />
          )}
        />
      </Card>
      {order.hasNonInvoiceReference && <div className="alert">El registro original incluye una referencia sin comprobante identificado.</div>}
      {can('processPurchases') && <OrderInvoices order={{
        orderType: 'HISTORICAL', orderId: order.id, orderNumber: order.number,
        supplierId: order.supplierId, supplierName: order.supplierName, workId: order.workId, workName: order.workName,
      }} />}
    </Page>
  );
}

export default function HistoricalOrderPage() {
  const { can } = useSession();
  return <RequirePerm ok={can('readEconomic')}><HistoricalOrderDetail /></RequirePerm>;
}
