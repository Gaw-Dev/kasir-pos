import type { CutMode, Order, OrderItem, PosConfig } from '../db/schema';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export interface EscPosReceiptPayload {
  config: PosConfig;
  order: Order;
  items: OrderItem[];
  isReprint?: boolean;
  ticketTitle?: string;
  includeTotals?: boolean;
}

function encodeText(text: string): number[] {
  const encoder = new TextEncoder();
  const normalized = text
    .replace(/•/g, '-')
    .replace(/—/g, '-')
    .replace(/[^\x20-\x7e]/g, ' ');
  return Array.from(encoder.encode(normalized));
}

function padLine(left: string, right: string, width: number): string {
  const space = Math.max(1, width - left.length - right.length);
  return left.slice(0, Math.max(0, width - right.length - 1)) + ' '.repeat(space) + right;
}

function formatIdr(amount: number): string {
  return 'Rp' + Math.round(amount).toLocaleString('id-ID');
}

function getCutBytes(mode: CutMode): number[] {
  // Partial cut: GS V 1 (0x1D 0x56 0x01)
  // Full cut:    GS V 0 (0x1D 0x56 0x00)
  return [GS, 0x56, mode === 'full' ? 0x00 : 0x01];
}

export function buildEscPosReceipt(payload: EscPosReceiptPayload): Uint8Array {
  const { config, order, items, isReprint, ticketTitle, includeTotals = true } = payload;
  const cols = config.paper_width_mm === 58 ? 32 : 48;
  const line = '-'.repeat(cols);
  const bytes: number[] = [];

  const pushLine = (txt = '') => {
    bytes.push(...encodeText(txt), LF);
  };

  // Init / Reset printer (ESC @)
  bytes.push(ESC, 0x40);

  // Center + Bold header
  bytes.push(ESC, 0x61, 0x01, ESC, 0x45, 0x01);
  pushLine(config.outlet_name);
  bytes.push(ESC, 0x45, 0x00);
  pushLine(config.outlet_address);
  pushLine(config.receipt_header);
  if (isReprint) {
    pushLine('*** REPRINT ***');
  }

  // Left align
  bytes.push(ESC, 0x61, 0x00);
  pushLine(line);
  pushLine(`No: ${order.order_number}`);
  pushLine(`Tgl: ${new Date(order.created_at).toLocaleString('id-ID')}`);
  if (ticketTitle) {
    bytes.push(ESC, 0x45, 0x01);
    pushLine(`*** ${ticketTitle.toUpperCase()} ***`);
    bytes.push(ESC, 0x45, 0x00);
  }
  pushLine(line);

  for (const item of items) {
    const label = `${item.qty}x ${item.product_name}`;
    const totalStr = formatIdr(item.line_total);
    pushLine(padLine(label, totalStr, cols));
    if (item.variant_note) {
      pushLine(`   (${item.variant_note})`);
    }
  }

  if (includeTotals) {
    pushLine(line);
    pushLine(padLine('Subtotal', formatIdr(order.subtotal), cols));
    if (order.discount > 0) {
      pushLine(padLine('Diskon', '-' + formatIdr(order.discount), cols));
    }
    if (order.tax > 0) {
      pushLine(padLine('Pajak', formatIdr(order.tax), cols));
    }

    bytes.push(ESC, 0x45, 0x01);
    pushLine(padLine('TOTAL', formatIdr(order.total), cols));
    bytes.push(ESC, 0x45, 0x00);

    pushLine(padLine(`Bayar (${order.payment_method.toUpperCase()})`, formatIdr(order.paid_amount), cols));
    pushLine(padLine('Kembali', formatIdr(order.change_amount), cols));
    pushLine(line);
  }

  // Footer
  bytes.push(ESC, 0x61, 0x01);
  pushLine(config.receipt_footer);

  // Feed kertas sebelum potong (ESC d n)
  const feed = Math.max(2, Math.min(8, config.feed_lines || 4));
  bytes.push(ESC, 0x64, feed);

  // Auto-cut Epson
  bytes.push(...getCutBytes(config.cut_mode));

  return new Uint8Array(bytes);
}

export function buildEscPosTestCut(config: PosConfig): Uint8Array {
  const cols = config.paper_width_mm === 58 ? 32 : 48;
  const bytes: number[] = [ESC, 0x40, ESC, 0x61, 0x01, ESC, 0x45, 0x01];
  bytes.push(...encodeText(config.outlet_name), LF);
  bytes.push(ESC, 0x45, 0x00);
  bytes.push(...encodeText('TEST PRINT & AUTO-CUT'), LF);
  bytes.push(...encodeText(`${config.paper_width_mm}mm | ${config.cut_mode.toUpperCase()}`), LF);
  bytes.push(...encodeText('='.repeat(Math.min(cols, 24))), LF);
  bytes.push(ESC, 0x64, Math.max(3, config.feed_lines || 4));
  bytes.push(...getCutBytes(config.cut_mode));
  return new Uint8Array(bytes);
}
