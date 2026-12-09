'use client';
import { EntitySearch } from '@/components/EntitySearch';
import { normalizeSearch } from '@/components/Combobox';
import { useAppRouter } from '@/lib/navigation';
import { unitSymbol } from '@/lib/units';
import Link from 'next/link';
import { Suspense, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  Search,
  Tags,
} from 'lucide-react';
import { Page, RequirePerm } from '@/components/shell';
import {
  Button,
  Card,
  Confirm,
  DefList,
  Empty,
  ErrorBox,
  Loading,
  TextArea,
  TextField,
  useToast,
} from '@/components/ui';
import { api, fieldErrors, type Schemas } from '@/lib/api';
import { useMutation, useApi } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { compareDecimal, dateInputToIso, formatDate, formatQty } from '@/lib/format';
import {
  LookupGate,
  QtyInput,
  positiveQty,
  useLookups,
} from '@/components/compras/common';
import { usePlanned, type PlannedRow } from '@/components/compras/usePlanned';

const STEPS = ['Obra', 'Rubro', 'Materiales', 'Fecha', 'Confirmar'] as const;
const INCOMPLETE_DEMAND = 'El presupuesto de referencia contiene suministros sin composición de materiales verificada. Los faltantes mostrados son orientativos; revisá esas partidas antes de completar el abastecimiento.';
const NEEDS_UNAVAILABLE = 'No se pudo verificar el faltante de materiales. Podés continuar con el pedido.';

function requestedExcess(quantity: string, remaining: string) {
  const [whole, fraction = ''] = quantity.split('.');
  const [remainingWhole, remainingFraction = ''] = remaining.split('.');
  const places = Math.max(fraction.length, remainingFraction.length);
  const requested = BigInt(whole + fraction.padEnd(places, '0'));
  const suggested = BigInt(remainingWhole + remainingFraction.padEnd(places, '0'));
  const scale = 10n ** BigInt(places);
  const excess = requested - suggested;
  return places === 0 ? String(excess) : `${excess / scale}.${String(excess % scale).padStart(places, '0')}`;
}

function NuevoPedido() {
  const sp = useSearchParams();
  const router = useAppRouter();
  const toast = useToast();
  const lk = useLookups();
  const [step, setStep] = useState(sp.get('workId') ? 1 : 0);
  const [workId, setWorkId] = useState(sp.get('workId') ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [materialQueryId,setMaterialQueryId]=useState('');
  const [requiredAt, setRequiredAt] = useState('');
  const [notes, setNotes] = useState('');
  const [confirm, setConfirm] = useState(false);
  const planned = usePlanned(workId || null);
  const needs = useApi<{ data: Schemas['NetNeeds'] }>(
    workId ? '/net-needs' : null,
    { workId },
  );
  const [coverageHash, setCoverageHash] = useState<string>();

  const activeWorks = lk.works.rows.filter((w) => w.status === 'ACTIVE');
  const catMaterials = useMemo(() => {
    const plannedIds = planned.plannedIds(categoryId);
    const s = normalizeSearch(search);
    // Catálogo activo del rubro + materiales previstos del rubro (etiquetas incluidas en la versión, aunque falten en el catálogo).
    const fromCatalog = lk.materials.rows
      .filter(
        (m) =>
          m.active && (m.categoryId === categoryId || plannedIds.has(m.id) || m.id===materialQueryId),
      )
      .map((m) => ({
        id: m.id,
        code: m.code,
        name: m.name,
        unit: lk.units.map.get(m.unitId)?.code ?? '',
      }));
    const known = new Set(fromCatalog.map((m) => m.id));
    const onlyPlanned = planned
      .plannedRows(categoryId)
      .filter((p) => !known.has(p.materialId))
      .map((p) => ({
        id: p.materialId,
        code: p.material.code,
        name: p.material.name,
        unit: unitSymbol(p.unit),
      }));
    return [...fromCatalog, ...onlyPlanned].filter(
      (m) =>
        materialQueryId ? m.id===materialQueryId : !s || s.split(' ').every(token=>normalizeSearch(m.name+' '+m.code).includes(token)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lk.materials.rows, categoryId, search, materialQueryId, planned.data]);

  const entered = Object.entries(qty).filter(([, v]) => v.trim() !== '');
  const invalid = entered.filter(([, v]) => !positiveQty(v)).map(([k]) => k);
  const lines = entered
    .filter(([, v]) => positiveQty(v))
    .map(([materialId, v]) => ({ materialId, quantity: positiveQty(v)! }));
  const workNeeds = !needs.loading && !needs.error && needs.data?.data.workId === workId
    ? needs.data.data : undefined;
  const needsByMaterial = new Map(workNeeds?.rows.map((row) => [row.materialId, row]));
  const excesses = lines.flatMap(({ materialId, quantity }) => {
    const row = needsByMaterial.get(materialId);
    if (row?.remaining == null || row.planned == null || compareDecimal(quantity, row.remaining) <= 0)
      return [];
    return [{ ...row, planned: row.planned, remaining: row.remaining, quantity, excess: requestedExcess(quantity, row.remaining) }];
  });
  const excessIds = new Set(excesses.map(({ materialId }) => materialId));
  const comparisonMissingRows = lines.some(({ materialId }) => {
    const row = needsByMaterial.get(materialId);
    return row?.remaining == null || row.planned == null;
  });
  const comparison = (
    <div aria-live="polite">
      {needs.loading || (!needs.error && !workNeeds) ? (
        <p className="small muted">Verificando cantidades contra el presupuesto…</p>
      ) : needs.error ? (
        <p className="note small">{NEEDS_UNAVAILABLE}</p>
      ) : !workNeeds?.referenceVersionId ? (
        <p className="note small">Esta obra no tiene un presupuesto de referencia para comparar las cantidades.</p>
      ) : (
        <div className="stack">
          {workNeeds.materialDemandIncomplete && <p className="alert warn">{INCOMPLETE_DEMAND}</p>}
          {comparisonMissingRows && <p className="note small">{NEEDS_UNAVAILABLE}</p>}
          {excesses.length > 0 ? (
            <div className="alert warn stack" data-testid="request-quantity-warning">
              <strong>Atención: estás solicitando más materiales de los necesarios según el presupuesto de referencia.</strong>
              {excesses.map(({ materialId, name, unit, planned, covered, remaining, quantity, excess }) => (
                <div key={materialId}>
                  <strong>{name}</strong>
                  <DefList items={[
                    ['Previsto en la obra', formatQty(planned, unit)],
                    ['Cubierto', formatQty(covered, unit)],
                    ['Faltante sugerido', formatQty(remaining, unit)],
                    ['Solicitado en este pedido', formatQty(quantity, unit)],
                    ['Exceso respecto del faltante sugerido', formatQty(excess, unit)],
                  ]} />
                </div>
              ))}
              <p className="small">Podés continuar con el pedido. Esta advertencia es informativa.</p>
            </div>
          ) : !workNeeds.materialDemandIncomplete && !comparisonMissingRows && lines.length > 0 ? (
            <p className="small muted">Las cantidades solicitadas están dentro de los faltantes sugeridos.</p>
          ) : null}
        </div>
      )}
    </div>
  );

  const create = useMutation((key: string, body: Schemas['RequestInput']) =>
    api.post<{ data: Schemas['RequestDetail'] }>('/requests', body, {
      idempotencyKey: key,
    }),
  );
  const errs = fieldErrors(create.error);

  const submit = async () => {
    const r = await create.run({
      workId,
      categoryId,
      requiredAt: dateInputToIso(requiredAt)!,
      notes: notes.trim() || undefined,
      lines,
      ...(coverageHash ? { coverageHash } : {}),
    });
    if (r) {
      toast.success('Pedido enviado a Compras');
      router.push(`/pedidos/${r.data.id}`);
    }
  };

  const canNext = [
    !!workId,
    !!categoryId,
    lines.length > 0 && invalid.length === 0,
    !!requiredAt,
    true,
  ][step];
  const today = new Date().toISOString().slice(0, 10);

  return (
    <Page title="Nuevo pedido" crumb={<Link href="/pedidos">Pedidos</Link>}>
      <LookupGate lk={lk}>
        <nav className="cmp-steps" aria-label="Pasos">
          {STEPS.map((s, i) => (
            <span key={s} aria-current={i === step ? 'step' : undefined}>
              {i + 1}. {s}
            </span>
          ))}
        </nav>

        {step === 0 && (
          <Card title="¿Para qué obra?">
            {activeWorks.length === 0 ? (
              <Empty title="No tenés obras activas asignadas" />
            ) : (
              <div className="stack">
                {activeWorks.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className="cmp-act"
                    aria-pressed={workId === w.id}
                    onClick={() => {
                      setWorkId(w.id);
                      setCoverageHash(undefined);
                      setStep(1);
                    }}
                  >
                    <Building2 size={22} aria-hidden />
                    <div>
                      <b>{w.name}</b>
                      <span>{w.code}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Card>
        )}

        {step === 1 && (
          <Card title="¿Qué rubro?">
            <div className="stack">
              {lk.categories.rows.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="cmp-act"
                  aria-pressed={categoryId === c.id}
                  onClick={() => {
                    if (c.id !== categoryId) setQty({});
                    setCategoryId(c.id);
                    setStep(2);
                  }}
                >
                  <Tags size={22} aria-hidden />
                  <div>
                    <b>{c.name}</b>
                    <span>{c.code}</span>
                  </div>
                </button>
              ))}
            </div>
          </Card>
        )}

        {step === 2 && (
          <Card title={`Materiales · ${lk.categoryName(categoryId)}`}>
            <div className="stack">
              {planned.loading ? (
                <Loading label="Buscando presupuesto de referencia…" />
              ) : planned.error ? (
                <div className="note small" data-testid="planned-error">
                  No se pudieron cargar los materiales previstos. Podés cargar
                  el pedido igual; lo previsto se ve en el detalle.
                </div>
              ) : planned.missing ? (
                <div className="note small" data-testid="planned-missing">
                  La obra no tiene presupuesto de referencia: no hay cantidades
                  previstas para comparar.
                </div>
              ) : planned.data ? (
                <PlannedSummary
                  rows={planned.plannedRows(categoryId)}
                  categoryName={lk.categoryName(categoryId)}
                />
              ) : null}
              {workNeeds?.referenceVersionId && (
                <>
                  <Button
                    variant="sec"
                    onClick={() => {
                      const ids = new Set(catMaterials.map((m) => m.id));
                      setQty(
                        Object.fromEntries(
                          workNeeds.rows.filter(
                              (r) =>
                                ids.has(r.materialId) &&
                                r.remaining !== null &&
                                compareDecimal(r.remaining, '0') > 0,
                            )
                            .map((r) => [r.materialId, r.remaining!]),
                        ),
                      );
                      setCoverageHash(workNeeds.coverageHash);
                    }}
                  >
                    Usar faltantes sugeridos
                  </Button>
                  <p className="small muted">
                    La cobertura se calcula por obra y material, compartida
                    entre rubros. Stock general sin asignar se informa por
                    separado.
                  </p>
                </>
              )}
              <ErrorBox error={needs.error} onRetry={needs.reload} />
              {workNeeds?.materialDemandIncomplete && <p className="alert warn">{INCOMPLETE_DEMAND}</p>}
              <div className="small muted">
                Las cantidades son editables. Podés pedir más de lo previsto,
                con advertencia y trazabilidad.
              </div>
              <EntitySearch resource="materials" label="Buscar material" text={search} id={materialQueryId} onChange={(q,id)=>{setSearch(q);setMaterialQueryId(id);}}/>

              {catMaterials.length === 0 ? (
                <Empty title="Sin materiales en este rubro" />
              ) : (
                <div>
                  {catMaterials.map((m) => {
                    const unit = m.unit;
                    const p = planned.plannedFor(m.id, categoryId)?.quantity;
                    const bad = invalid.includes(m.id);
                    const need = needsByMaterial.get(m.id);
                    return (
                      <div key={m.id} className="cmp-line">
                        <div className="nm">
                          <b>{m.name}</b>
                          <span>
                            {m.code} · unidad {unit}
                            {p ? ` · previsto ${formatQty(p, unit)}` : ''}
                          </span>
                          {need && (
                            <span>
                              Previsto {need.planned ?? 'sin referencia'} ·
                              cubierto {need.covered} (consumido {need.consumed}{' '}
                              + obra {need.workAvailable} + pendiente{' '}
                              {need.pendingCoverage}) · faltante{' '}
                              {need.remaining ?? 'sin referencia'} · stock
                              general{' '}
                              {need.generalAvailable ??
                                'con acceso restringido'}
                            </span>
                          )}
                          {need?.warnings.map((w) => (
                            <span className="err" key={w}>
                              {w}
                            </span>
                          ))}
                          {excessIds.has(m.id) && (
                            <p className="alert warn" role="status">
                              La cantidad solicitada supera el faltante sugerido. Podés continuar.
                            </p>
                          )}
                          {bad && (
                            <span
                              className="err"
                              style={{ color: 'var(--bad)', display: 'block' }}
                            >
                              Cantidad inválida
                            </span>
                          )}
                        </div>
                        <QtyInput
                          label={`Cantidad de ${m.name} (${unit})`}
                          value={qty[m.id] ?? ''}
                          invalid={bad}
                          onChange={(v) => setQty((q) => ({ ...q, [m.id]: v }))}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="small muted">
                {lines.length} materiales con cantidad.
              </div>
            </div>
          </Card>
        )}

        {step === 3 && (
          <Card title="¿Para cuándo lo necesitás?">
            <div className="stack">
              <TextField
                label="Fecha requerida"
                type="date"
                min={today}
                value={requiredAt}
                onChange={(e) => setRequiredAt(e.target.value)}
                style={{ minHeight: 48, fontSize: 16 }}
                error={errs.requiredAt}
              />
              <TextArea
                label="Observaciones (opcional)"
                value={notes}
                maxLength={4000}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Acceso, horario de descarga, contacto en obra…"
              />
            </div>
          </Card>
        )}

        {step === 4 && (
          <Card title="Revisá y confirmá">
            <div className="stack">
              {comparison}
              <DefList
                items={[
                  ['Obra', lk.workName(workId)],
                  ['Rubro', lk.categoryName(categoryId)],
                  ['Requerido para', formatDate(dateInputToIso(requiredAt))],
                  ['Observaciones', notes || '—'],
                ]}
              />
              <div>
                {lines.map((l) => (
                  <div key={l.materialId} className="cmp-line">
                    <div className="nm">
                      <b>
                        {lk.material(l.materialId)?.name ??
                          planned.plannedFor(l.materialId, categoryId)?.material
                            .name ??
                          'Material'}
                      </b>
                      <span>
                        {lk.material(l.materialId)?.code ??
                          planned.plannedFor(l.materialId, categoryId)?.material
                            .code}
                      </span>
                    </div>
                    <b>
                      {formatQty(
                        l.quantity,
                        lk.unitOf(l.materialId) ||
                          unitSymbol(
                            planned.plannedFor(l.materialId, categoryId)?.unit,
                          ),
                      )}
                    </b>
                  </div>
                ))}
              </div>
              <ErrorBox error={create.error} />
            </div>
          </Card>
        )}

        <div className="cmp-bar">
          <Button
            variant="sec"
            size="lg"
            disabled={step === 0 || create.pending}
            onClick={() => setStep(step - 1)}
          >
            <ArrowLeft /> Atrás
          </Button>
          {step < 4 ? (
            <Button
              size="lg"
              disabled={!canNext}
              onClick={() => setStep(step + 1)}
            >
              Siguiente <ArrowRight />
            </Button>
          ) : (
            <Button
              size="lg"
              variant="ok"
              loading={create.pending}
              onClick={() => setConfirm(true)}
            >
              <Check /> Enviar pedido
            </Button>
          )}
        </div>
        <Confirm
          open={confirm}
          title="Enviar pedido"
          confirmLabel="Enviar"
          tone="ok"
          pending={create.pending}
          error={create.error}
          onClose={() => setConfirm(false)}
          onConfirm={submit}
        >
          <div className="stack">
            {comparison}
            <p>Se enviará a Compras un pedido de {lines.length} materiales para {lk.workName(workId)}.</p>
          </div>
        </Confirm>
      </LookupGate>
    </Page>
  );
}

/** Materiales previstos del rubro por el presupuesto de referencia (sin economía), visibles antes de crear el pedido. */
function PlannedSummary({
  rows,
  categoryName,
}: {
  rows: PlannedRow[];
  categoryName: string;
}) {
  if (!rows.length)
    return (
      <div className="note small" data-testid="planned-empty">
        El presupuesto de referencia no prevé materiales para {categoryName}.
      </div>
    );
  return (
    <div className="note small" data-testid="planned-summary">
      <b>Previsto en el presupuesto de referencia · {categoryName}</b>
      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
        {rows.map((r) => (
          <li key={`${r.categoryId}-${r.materialId}`}>
            {r.material.code} · {r.material.name}:{' '}
            <b>{formatQty(r.quantity, unitSymbol(r.unit))}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function NuevoPedidoPage() {
  const { can } = useSession();
  return (
    <RequirePerm ok={can('createRequest')}>
      <Suspense fallback={<Loading />}>
        <NuevoPedido />
      </Suspense>
    </RequirePerm>
  );
}
