'use client';

import { useEffect, useState } from 'react';
import { DefList } from '@/components/ui';
import { api, type Schemas } from '@/lib/api';
import { formatQty } from '@/lib/format';

export function QuantityWarning({ input, showClear = false }: {
  input: Schemas['OrderQuantityCheckInput'];
  showClear?: boolean;
}) {
  const request = JSON.stringify(input);
  return <QuantityResult key={request} request={request} showClear={showClear} />;
}

function QuantityResult({ request, showClear }: { request: string; showClear: boolean }) {
  const [result, setResult] = useState<Schemas['OrderQuantityCheck'] | null>();
  useEffect(() => {
    const controller = new AbortController();
    api.post<{ data: Schemas['OrderQuantityCheck'] }>('/purchase-orders/quantity-check', JSON.parse(request), {
      signal: controller.signal,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(() => {
      if (!controller.signal.aborted) setResult(null);
    });
    return () => controller.abort();
  }, [request]);

  if (result === undefined) return <p className="small muted" role="status">Verificando cantidades contra el presupuesto…</p>;
  if (result === null) return <p className="small muted" role="status">No se pudo verificar la comparación de cantidades con el presupuesto.</p>;
  if (!result.referenceVersionId)
    return <p className="small muted" role="status">Esta obra no tiene un presupuesto de referencia para comparar las cantidades.</p>;

  if (result.warnings.length === 0 && !result.materialDemandIncomplete)
    return showClear ? <p className="small muted" role="status">Las cantidades evaluadas están dentro de lo previsto en el presupuesto.</p> : null;

  const exceeds = result.warnings.some((item) => item.excess !== null);
  return (
    <div aria-live="polite">
      {result.materialDemandIncomplete && (
        <p className="note small">La comparación es orientativa porque faltan composiciones verificadas en el presupuesto de referencia.</p>
      )}
      {result.warnings.length > 0 && (
        <div className="alert warn stack" data-testid="oc-quantity-warning">
          <strong>{exceeds ? 'Atención: estás superando lo previsto en el presupuesto.' : 'Materiales fuera del presupuesto de referencia'}</strong>
          {result.warnings.map((item) => (
            <div key={item.materialId}>
              <strong>{item.code} · {item.name}</strong>
              {item.planned === null ? <p>Material no previsto en el presupuesto de referencia.</p> : null}
              <DefList items={[
                ...(item.planned === null ? [] : [['Previsto', formatQty(item.planned, item.unit)] as [string, string]]),
                ['Comprado anteriormente', formatQty(item.purchased, item.unit)],
                ['Esta OC', formatQty(item.proposed, item.unit)],
                ['Total', formatQty(item.total, item.unit)],
                ...(item.excess === null ? [] : [['Exceso', formatQty(item.excess, item.unit)] as [string, string]]),
              ]} />
            </div>
          ))}
          <p className="small">Podés continuar con la compra. Esta advertencia es informativa.</p>
        </div>
      )}
    </div>
  );
}
