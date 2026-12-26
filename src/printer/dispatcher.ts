import type { Order, OrderItem, PosConfig, PrinterRoute } from '../db/schema';
import { buildEscPosReceipt, rasterizeReceiptLogo } from './escpos';
import { printRawBytes, type PrintResult } from './transport';

export type PrintMode = 'payment_single' | 'delta_only' | 'full_bill';

export interface StationPrintLog {
  orderId: string;
  routeId: string;
  mode: PrintMode;
  printedQtyByItem: Record<string, number>;
  updatedAt: string;
}

export interface DispatchOptions {
  config: PosConfig;
  order: Order;
  items: OrderItem[];
  routes: PrinterRoute[];
  selectedRouteIds: string[]; // Saat bayar: default [cashierRouteId]
  mode: PrintMode;
  previousLogs: Record<string, StationPrintLog>; // key: `${orderId}:${routeId}`
  isReprint?: boolean;
}

export interface StationDispatchReport {
  routeId: string;
  routeName: string;
  result: PrintResult;
  sentItemCount: number;
  nextLog?: StationPrintLog;
}

export function computeDeltaItems(
  items: OrderItem[],
  prevLog?: StationPrintLog,
  mode: PrintMode = 'delta_only'
): { itemsToPrint: OrderItem[]; nextPrintedQty: Record<string, number> } {
  const prevQty = prevLog?.printedQtyByItem ?? {};
  const nextPrintedQty: Record<string, number> = { ...prevQty };

  if (mode === 'full_bill' || mode === 'payment_single') {
    for (const item of items) {
      nextPrintedQty[item.id] = Math.max(prevQty[item.id] ?? 0, item.qty);
    }
    return { itemsToPrint: items, nextPrintedQty };
  }

  const deltaItems: OrderItem[] = [];
  for (const item of items) {
    const alreadySent = prevQty[item.id] ?? 0;
    const diff = item.qty - alreadySent;
    if (diff > 0) {
      deltaItems.push({
        ...item,
        qty: diff,
        line_total: item.unit_price ? item.unit_price * diff : item.line_total,
      });
      nextPrintedQty[item.id] = item.qty;
    }
  }

  return { itemsToPrint: deltaItems, nextPrintedQty };
}

export async function dispatchOrderPrints(
  opts: DispatchOptions
): Promise<StationDispatchReport[]> {
  const { config, order, items, routes, selectedRouteIds, mode, previousLogs, isReprint } = opts;
  const targetRoutes = routes.filter((r) => selectedRouteIds.includes(r.id));
  const reports: StationDispatchReport[] = [];

  const logoRaster = config.receipt_logo
    ? await rasterizeReceiptLogo(config.receipt_logo, config.paper_width_mm)
    : undefined;

  for (const route of targetRoutes) {
    const logKey = `${order.id}:${route.id}`;
    const prevLog = previousLogs[logKey];
    const { itemsToPrint, nextPrintedQty } = computeDeltaItems(items, prevLog, mode);

    if (mode === 'delta_only' && itemsToPrint.length === 0) {
      reports.push({
        routeId: route.id,
        routeName: route.name ?? route.id,
        result: { ok: true, message: 'Tidak ada item tambahan baru untuk stasiun ini.' },
        sentItemCount: 0,
      });
      continue;
    }

    const ticketTitle =
      mode === 'delta_only'
        ? 'TAMBAHAN BILL'
        : mode === 'full_bill'
          ? 'FULL BILL'
          : undefined;

    const bytes = buildEscPosReceipt({
      config,
      order,
      items: itemsToPrint,
      isReprint,
      ticketTitle,
      includeTotals: mode === 'payment_single' || mode === 'full_bill',
      logoRaster,
    });

    // Sequential + jeda singkat agar Bluetooth SPP / LAN tidak tabrakan
    let res = await printRawBytes(config, bytes, route);
    if (!res.ok) {
      await new Promise((r) => setTimeout(r, 350));
      res = await printRawBytes(config, bytes, route);
    }

    reports.push({
      routeId: route.id,
      routeName: route.name ?? route.id,
      result: res,
      sentItemCount: itemsToPrint.length,
      nextLog: res.ok
        ? {
            orderId: order.id,
            routeId: route.id,
            mode,
            printedQtyByItem: nextPrintedQty,
            updatedAt: new Date().toISOString(),
          }
        : undefined,
    });

    await new Promise((r) => setTimeout(r, 300));
  }

  return reports;
}