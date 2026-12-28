import type { CutMode, Order, OrderItem, PosConfig, ReceiptSectionSettings, RouteReceiptSettings } from '../db/schema';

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
  style?: RouteReceiptSettings;
  logoRaster?: Uint8Array;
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

export async function rasterizeReceiptLogo(dataUrl: string, paperWidthMm: 58 | 80): Promise<Uint8Array | undefined> {
  if (!dataUrl) return undefined;
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const natW = image.naturalWidth || image.width;
      const natH = image.naturalHeight || image.height;
      if (!natW || !natH) {
        resolve(undefined);
        return;
      }

      // Batasi ukuran agar buffer SPP/LAN tidak jebol & duty cycle thermal aman
      const maxWidth = paperWidthMm === 58 ? 224 : 352;
      const maxHeight = paperWidthMm === 58 ? 84 : 112;
      const scale = Math.min(maxWidth / natW, maxHeight / natH, 1);

      const rawWidth = Math.max(8, Math.round(natW * scale));
      const width = Math.min(maxWidth, Math.max(8, Math.floor(rawWidth / 8) * 8));
      const height = Math.max(1, Math.round(natH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) {
        resolve(undefined);
        return;
      }

      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);

      const pixels = context.getImageData(0, 0, width, height).data;
      const byteWidth = width / 8;
      // Mode 0x00 = normal density (lebih stabil daripada double/quad di banyak printer)
      const header = [
        GS, 0x76, 0x30, 0x00,
        byteWidth & 0xff, (byteWidth >> 8) & 0xff,
        height & 0xff, (height >> 8) & 0xff,
      ];
      const raster = new Uint8Array(header.length + byteWidth * height + 1);
      raster.set(header, 0);

      let cursor = header.length;
      for (let y = 0; y < height; y++) {
        for (let bx = 0; bx < byteWidth; bx++) {
          let value = 0;
          for (let bit = 0; bit < 8; bit++) {
            const x = bx * 8 + bit;
            const offset = (y * width + x) * 4;
            const luminance = (pixels[offset] * 299 + pixels[offset + 1] * 587 + pixels[offset + 2] * 114) / 1000;
            if (luminance < 160) value |= 0x80 >> bit;
          }
          raster[cursor++] = value;
        }
      }
      raster[cursor] = LF;
      resolve(raster);
    };
    image.onerror = () => resolve(undefined);
    image.src = dataUrl;
  });
}

const DEFAULT_STYLE: RouteReceiptSettings = {
  header: { align: 'center', size: 1, bold: true, enabled: true },
  order_info: { align: 'left', size: 1, bold: false, enabled: true },
  items: { align: 'left', size: 1, bold: false, enabled: true },
  totals: { align: 'left', size: 1, bold: false, enabled: true },
  footer: { align: 'center', size: 1, bold: false, enabled: true },
  show_item_price: true,
};

function styleBytes(style: ReceiptSectionSettings): number[] {
  const align = style.align === 'center' ? 1 : style.align === 'right' ? 2 : 0;
  const scale = Math.max(1, Math.min(3, style.size)) - 1;
  return [ESC, 0x61, align, ESC, 0x21, scale * 0x11, ESC, 0x45, style.bold ? 1 : 0];
}

function resetTextStyle(): number[] {
  return [ESC, 0x61, 0x00, ESC, 0x21, 0x00, ESC, 0x45, 0x00];
}

export function buildEscPosReceipt(payload: EscPosReceiptPayload): Uint8Array {
  const { config, order, items, isReprint, ticketTitle, includeTotals = true, logoRaster } = payload;
  const style = payload.style ?? DEFAULT_STYLE;
  const cols = config.paper_width_mm === 58 ? 32 : 48;
  const line = '-'.repeat(cols);
  const bytes: number[] = [];

  const pushLine = (txt = '') => {
    bytes.push(...encodeText(txt), LF);
  };

  // Init / Reset printer (ESC @)
  bytes.push(ESC, 0x40);

  if (style.header.enabled) {
    bytes.push(...styleBytes(style.header));
    if (logoRaster?.length) {
      // Pastikan align tengah sebelum raster lalu reset setelahnya
      bytes.push(ESC, 0x61, 0x01, ...logoRaster, LF, ...styleBytes(style.header));
    }
    pushLine(config.outlet_name);
    pushLine(config.outlet_address);
    pushLine(config.receipt_header);
    bytes.push(...resetTextStyle());
  }
  if (style.order_info.enabled) {
    bytes.push(...styleBytes(style.order_info));
    pushLine(line);
    pushLine(`No: ${order.order_number}`);
    pushLine(`Tgl: ${new Date(order.created_at).toLocaleString('id-ID')}`);
    if (order.customer_name) pushLine(`Nama: ${order.customer_name}`);
    if (order.waiter_name) pushLine(`Waiter: ${order.waiter_name}`);
    if (order.reservation_name) pushLine(`Reservasi: ${order.reservation_name}`);
    if (isReprint) pushLine('*** REPRINT ***');
    if (ticketTitle) pushLine(`*** ${ticketTitle.toUpperCase()} ***`);
    bytes.push(...resetTextStyle());
  }
  if (style.items.enabled) {
    bytes.push(...styleBytes(style.items));
    pushLine(line);
    for (const item of items) {
      const label = `${item.qty}x ${item.product_name}`;
      pushLine(style.show_item_price ? padLine(label, formatIdr(item.line_total), cols) : label);
      if (item.variant_note && item.variant_note !== 'Standard') pushLine(`   (${item.variant_note})`);
      if (item.note) pushLine(`   Catatan: ${item.note}`);
    }
    bytes.push(...resetTextStyle());
  }

  if (includeTotals && style.totals.enabled) {
    bytes.push(...styleBytes(style.totals));
    pushLine(line);
    pushLine(padLine('Subtotal', formatIdr(order.subtotal), cols));
    if (order.discount > 0) pushLine(padLine('Diskon', '-' + formatIdr(order.discount), cols));
    if (order.taxes?.length) {
      for (const tax of order.taxes.filter((entry) => entry.enabled)) {
        pushLine(padLine(`${tax.name} (${tax.percent}%)`, formatIdr(Math.max(0, order.subtotal - order.discount) * tax.percent / 100), cols));
      }
    } else if (order.tax > 0) pushLine(padLine('Pajak', formatIdr(order.tax), cols));
    bytes.push(ESC, 0x45, 0x01);
    pushLine(padLine('TOTAL', formatIdr(order.total), cols));
    bytes.push(ESC, 0x45, 0x00);
    if (order.status === 'paid') {
      pushLine(padLine(`Bayar (${order.payment_method.toUpperCase()})`, formatIdr(order.paid_amount), cols));
      pushLine(padLine('Kembali', formatIdr(order.change_amount), cols));
    } else pushLine('BELUM DIBAYAR');
    pushLine(line);
    bytes.push(...resetTextStyle());
  }

  if (style.footer.enabled) {
    bytes.push(...styleBytes(style.footer));
    pushLine(config.receipt_footer);
    bytes.push(...resetTextStyle());
  }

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