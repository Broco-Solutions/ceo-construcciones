// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Los componentes del módulo usan JSX sin import explícito de React (runtime clásico en vitest).
vi.hoisted(async () => {
  (globalThis as { React?: unknown }).React = (await import('react')).default;
});
vi.mock('@/lib/session', () => ({ useSession: () => ({ user: { id: 'u1', name: 'Yo' }, can: () => true }) }));
import { AmountWarning, ROUNDING_WARNING, ExistingOrdersWarning, OrderTotal, OrderUnitPrice, type OrderDetail } from '@/components/compras/common';
import { emptyLine, lineFrom, toCommercial } from '@/components/compras/CommercialLines';

afterEach(cleanup);

const base = {
  currency: 'ARS',
  taxBasis: 'EXCLUDED',
  totalAmount: '10',
  amountWarning: null,
  lines: [{ lineAmount: '10' }],
} as unknown as OrderDetail;

describe('AmountWarning', () => {
  it('no se muestra si el servidor informa importes', () => {
    render(<AmountWarning order={base} />);
    expect(screen.queryByTestId('oc-rounding-warning')).toBeNull();
  });
  it('muestra la advertencia con ROUNDING_POLICY_REQUIRED', () => {
    render(<AmountWarning order={{ ...base, totalAmount: null, amountWarning: 'ROUNDING_POLICY_REQUIRED', lines: [{ lineAmount: null }] } as unknown as OrderDetail} />);
    expect(screen.getByTestId('oc-rounding-warning').textContent).toContain(ROUNDING_WARNING);
  });
  it('muestra la advertencia si algún importe es null aunque falte amountWarning', () => {
    render(<AmountWarning order={{ ...base, lines: [{ lineAmount: null }] } as unknown as OrderDetail} />);
    expect(screen.getByTestId('oc-rounding-warning')).toBeTruthy();
  });
});

describe('ExistingOrdersWarning', () => {
  it('lista OC existentes con enlace y pide confirmación explícita', () => {
    const onAck = vi.fn();
    render(<ExistingOrdersWarning existing={{ rows: [{ id: 'o1', number: 7, status: 'DRAFT' } as never], total: 1, loading: false, error: null }} ack={false} onAck={onAck} />);
    const link = screen.getByText('OC-7') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/ordenes/o1');
    (screen.getByTestId('oc-duplicate-ack') as HTMLInputElement).click();
    expect(onAck).toHaveBeenCalledWith(true);
  });
  it('no muestra nada sin órdenes', () => {
    render(<ExistingOrdersWarning existing={{ rows: [], total: 0, loading: false, error: null }} ack={false} onAck={() => {}} />);
    expect(screen.queryByTestId('oc-duplicate-warning')).toBeNull();
  });
});

describe('Precios de órdenes de compra', () => {
  it('conserva el precio vacío como null y el cero explícito como decimal', () => {
    const line = emptyLine('material', '2');
    expect(toCommercial([line]).ok).toBe(false);
    expect(toCommercial([line], true)).toMatchObject({ ok: true, out: [{ unitPrice: null }] });
    expect(toCommercial([{ ...line, unitPrice: '0' }], true)).toMatchObject({ ok: true, out: [{ unitPrice: '0' }] });
    expect(toCommercial([{ ...line, unitPrice: '3,25' }], true)).toMatchObject({ ok: true, out: [{ unitPrice: '3.25' }] });
    expect(toCommercial([{ ...line, unitPrice: 'xyz' }], true).ok).toBe(false);
    expect(lineFrom({ ...line, unitPrice: null }).unitPrice).toBe('');
  });

  it('muestra Pendiente y oculta el total parcial y el aviso de redondeo', () => {
    const pending = { unitPrice: null, confirmedUnitPrice: null, priceStatus: 'PENDING', lineAmount: null } as OrderDetail['lines'][number];
    const estimated = { ...pending, priceStatus: 'ESTIMATED', unitPrice: '5', lineAmount: '10' } as const;
    const order: OrderDetail = { ...base, lines: [pending, estimated], totalAmount: null, amountWarning: 'PRICE_PENDING' };
    render(<><OrderUnitPrice line={pending} currency="ARS" /><OrderTotal order={order} /><AmountWarning order={order} /></>);
    expect(screen.getByText('Pendiente')).toBeTruthy();
    expect(screen.getByTestId('oc-total-amount').textContent).toBe('Total pendiente de completar');
    expect(screen.queryByTestId('oc-rounding-warning')).toBeNull();
  });

  it('etiqueta el total y los precios estimativos, incluso el cero explícito', () => {
    const estimated = { priceStatus: 'ESTIMATED', unitPrice: '0', confirmedUnitPrice: null } as OrderDetail['lines'][number];
    const confirmed = { ...estimated, priceStatus: 'CONFIRMED', confirmedUnitPrice: '5' } as const;
    render(<>
      <OrderUnitPrice line={estimated} currency="ARS" />
      <OrderUnitPrice line={confirmed} currency="ARS" />
      <OrderTotal order={{ ...base, lines: [estimated, confirmed] }} />
    </>);
    expect(screen.getByText(/0,00 · Estimativo/)).toBeTruthy();
    expect(screen.getByText(/5,00 · Confirmado/)).toBeTruthy();
    expect(screen.getByTestId('oc-total-amount').textContent).toMatch(/^Total estimativo/);
  });
});
