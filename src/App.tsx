import { useEffect, useMemo, useState } from 'react';
import type { Order, OrderItem, PosConfig, Product, ProductCategory } from './db/schema';
import {
  exportBackupJson,
  generateOrderNumber,
  getConfig,
  getOrderItemsByOrderId,
  getOrders,
  getProducts,
  initLocalDatabase,
  saveConfig,
  saveOrderTransaction,
} from './db/storage';
import { buildEscPosReceipt } from './printer/escpos';
import { printRawBytes, testCutPrinter } from './printer/transport';

interface CartLine {
  key: string;
  product: Product;
  variantNote: string;
  qty: number;
}

const CATEGORY_LABELS: Record<string, string> = {
  all: 'Semua',
  hot_coffee: 'Hot Coffee',
  iced_coffee: 'Iced Coffee',
  black_coffee: 'Black',
  flavored_coffee: 'Flavored',
  milk_drinks: 'Milk Drinks',
  special_teas: 'Special Teas',
  bottled_250ml: 'Botol 250ml',
  bottled_1l: 'Botol 1L',
};

const QUICK_VARIANTS = ['Standard', 'Hot', 'Iced', 'Less Ice', '250ml', '1L'];

function formatIdr(n: number): string {
  return 'Rp' + Math.round(n).toLocaleString('id-ID');
}

export function App() {
  const [tab, setTab] = useState<'pos' | 'orders' | 'printer'>('pos');
  const [config, setConfig] = useState<PosConfig>(() => {
    initLocalDatabase();
    return getConfig();
  });
  const [products] = useState<Product[]>(() => getProducts());
  const [orders, setOrders] = useState<Order[]>(() => getOrders());

  const [category, setCategory] = useState<string>('all');
  const [selectedVariant, setSelectedVariant] = useState<string>('Standard');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'qris' | 'transfer'>('cash');
  const [paidInput, setPaidInput] = useState<string>('50000');
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);

  useEffect(() => {
    initLocalDatabase();
  }, []);

  const filteredProducts = useMemo(() => {
    if (category === 'all') return products;
    return products.filter((p) => p.category === (category as ProductCategory));
  }, [products, category]);

  const subtotal = useMemo(
    () => cart.reduce((sum, line) => sum + line.product.base_price * line.qty, 0),
    [cart]
  );
  const tax = useMemo(() => Math.round(subtotal * (config.tax_percent / 100)), [subtotal, config.tax_percent]);
  const total = subtotal + tax;
  const paidAmount = paymentMethod === 'cash' ? Math.max(0, Number(paidInput) || 0) : total;
  const changeAmount = Math.max(0, paidAmount - total);

  function addToCart(product: Product) {
    const variantNote = selectedVariant;
    const key = `${product.id}::${variantNote}`;
    setCart((prev) => {
      const found = prev.find((x) => x.key === key);
      if (found) {
        return prev.map((x) => (x.key === key ? { ...x, qty: x.qty + 1 } : x));
      }
      return [...prev, { key, product, variantNote, qty: 1 }];
    });
  }

  function updateQty(key: string, delta: number) {
    setCart((prev) =>
      prev
        .map((x) => (x.key === key ? { ...x, qty: x.qty + delta } : x))
        .filter((x) => x.qty > 0)
    );
  }

  async function handleCheckoutAndPrint() {
    if (cart.length === 0 || busy) return;
    if (paymentMethod === 'cash' && paidAmount < total) {
      setStatusMsg('Nominal tunai kurang dari total.');
      return;
    }

    setBusy(true);
    try {
      const orderId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
      const orderNumber = generateOrderNumber(orders.length);
      const nowIso = new Date().toISOString();

      const order: Order = {
        id: orderId,
        order_number: orderNumber,
        member_id: null,
        subtotal,
        discount: 0,
        tax,
        total,
        payment_method: paymentMethod,
        paid_amount: paidAmount,
        change_amount: changeAmount,
        status: 'paid',
        created_at: nowIso,
      };

      const items: OrderItem[] = cart.map((line, idx) => ({
        id: `${orderId}-${idx + 1}`,
        order_id: orderId,
        product_id: line.product.id,
        product_name: line.product.name,
        variant_note: line.variantNote,
        qty: line.qty,
        unit_price: line.product.base_price,
        line_total: line.product.base_price * line.qty,
      }));

      saveOrderTransaction(order, items);
      setOrders(getOrders());

      const raw = buildEscPosReceipt({ config, order, items });
      const res = await printRawBytes(config, raw);

      setCart([]);
      setStatusMsg(`Order ${orderNumber} tersimpan. ${res.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleReprint(order: Order) {
    setBusy(true);
    try {
      const items = getOrderItemsByOrderId(order.id);
      const raw = buildEscPosReceipt({ config, order, items, isReprint: true });
      const res = await printRawBytes(config, raw);
      setStatusMsg(`Reprint ${order.order_number}: ${res.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestCut() {
    setBusy(true);
    try {
      const res = await testCutPrinter(config);
      setStatusMsg(res.message);
    } finally {
      setBusy(false);
    }
  }

  function handleSaveConfig() {
    saveConfig(config);
    setStatusMsg('Pengaturan POS & printer tersimpan.');
  }

  function handleDownloadBackup() {
    const json = exportBackupJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lagota-pos-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg('Backup JSON berhasil diunduh.');
  }

  const dailySales = useMemo(
    () => orders.filter((o) => o.status === 'paid').reduce((sum, o) => sum + o.total, 0),
    [orders]
  );

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', padding: 16, maxWidth: 1200, margin: '0 auto' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>{config.outlet_name}</h1>
          <small style={{ color: '#555' }}>
            Offline POS • Rekap: {formatIdr(dailySales)} • {config.paper_width_mm}mm ({config.cut_mode})
          </small>
        </div>
        <nav style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => setTab('pos')}>Kasir</button>
          <button onClick={() => setTab('orders')}>Riwayat ({orders.length})</button>
          <button onClick={() => setTab('printer')}>Printer & Backup</button>
        </nav>
      </header>

      {statusMsg && (
        <div style={{ padding: 10, marginBottom: 12, background: '#eef6ff', border: '1px solid #9ec5fe', borderRadius: 6 }}>
          {statusMsg}
        </div>
      )}

      {tab === 'pos' && (
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 16 }}>
          <section>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setCategory(key)}
                  style={{ fontWeight: category === key ? 700 : 400 }}
                >
                  {label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {QUICK_VARIANTS.map((v) => (
                <button
                  key={v}
                  onClick={() => setSelectedVariant(v)}
                  style={{ fontWeight: selectedVariant === v ? 700 : 400 }}
                >
                  Varian: {v}
                </button>
              ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
              {filteredProducts.map((p) => (
                <button
                  key={p.id}
                  onClick={() => addToCart(p)}
                  style={{ padding: 12, textAlign: 'left', borderRadius: 8, border: '1px solid #ccc', cursor: 'pointer' }}
                >
                  <div style={{ fontWeight: 600 }}>{p.name}</div>
                  <div style={{ fontSize: 12, color: '#666' }}>{p.sku}</div>
                  <div style={{ marginTop: 6 }}>{formatIdr(p.base_price)}</div>
                </button>
              ))}
            </div>
          </section>

          <aside style={{ border: '1px solid #ccc', borderRadius: 8, padding: 12 }}>
            <h2 style={{ marginTop: 0, fontSize: 16 }}>Keranjang</h2>
            {cart.length === 0 ? (
              <p style={{ color: '#666' }}>Belum ada item.</p>
            ) : (
              cart.map((line) => (
                <div key={line.key} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <div>
                    <div>{line.product.name}</div>
                    <small style={{ color: '#666' }}>
                      {line.variantNote} • {formatIdr(line.product.base_price)}
                    </small>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button onClick={() => updateQty(line.key, -1)}>-</button>
                    <span>{line.qty}</span>
                    <button onClick={() => updateQty(line.key, 1)}>+</button>
                  </div>
                </div>
              ))
            )}

            <hr />
            <div>Subtotal: {formatIdr(subtotal)}</div>
            <div>Pajak: {formatIdr(tax)}</div>
            <div style={{ fontWeight: 700, fontSize: 18 }}>Total: {formatIdr(total)}</div>

            <div style={{ marginTop: 10 }}>
              <label>Metode: </label>
              <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as 'cash' | 'qris' | 'transfer')}>
                <option value="cash">Cash</option>
                <option value="qris">QRIS</option>
                <option value="transfer">Transfer</option>
              </select>
            </div>

            {paymentMethod === 'cash' && (
              <div style={{ marginTop: 8 }}>
                <label>Bayar: </label>
                <input
                  type="number"
                  value={paidInput}
                  onChange={(e) => setPaidInput(e.target.value)}
                  style={{ width: '100%' }}
                />
                <div>Kembali: {formatIdr(changeAmount)}</div>
              </div>
            )}

            <button
              disabled={cart.length === 0 || busy}
              onClick={handleCheckoutAndPrint}
              style={{ width: '100%', marginTop: 12, padding: 12, fontWeight: 700 }}
            >
              {busy ? 'Memproses...' : 'Bayar & Cetak (Auto-Cut)'}
            </button>
          </aside>
        </div>
      )}

      {tab === 'orders' && (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th align="left">No Struk</th>
              <th align="left">Waktu</th>
              <th align="left">Metode</th>
              <th align="right">Total</th>
              <th align="right">Aksi</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td>{o.order_number}</td>
                <td>{new Date(o.created_at).toLocaleString('id-ID')}</td>
                <td>{o.payment_method.toUpperCase()}</td>
                <td align="right">{formatIdr(o.total)}</td>
                <td align="right">
                  <button disabled={busy} onClick={() => handleReprint(o)}>Reprint</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'printer' && (
        <section style={{ maxWidth: 520, display: 'grid', gap: 10 }}>
          <label>
            Transport:
            <select
              value={config.printer_transport}
              onChange={(e) => setConfig({ ...config, printer_transport: e.target.value as PosConfig['printer_transport'] })}
            >
              <option value="lan">LAN (TCP 9100)</option>
              <option value="bluetooth">Bluetooth (SPP)</option>
            </select>
          </label>
          <label>
            IP Printer / MAC BT:
            <input
              value={config.printer_ip}
              onChange={(e) => setConfig({ ...config, printer_ip: e.target.value })}
            />
          </label>
          <label>
            Port TCP:
            <input
              type="number"
              value={config.printer_port}
              onChange={(e) => setConfig({ ...config, printer_port: Number(e.target.value) || 9100 })}
            />
          </label>
          <label>
            Lebar Kertas:
            <select
              value={config.paper_width_mm}
              onChange={(e) => setConfig({ ...config, paper_width_mm: Number(e.target.value) as 58 | 80 })}
            >
              <option value={80}>80mm</option>
              <option value={58}>58mm</option>
            </select>
          </label>
          <label>
            Mode Auto-Cut:
            <select
              value={config.cut_mode}
              onChange={(e) => setConfig({ ...config, cut_mode: e.target.value as PosConfig['cut_mode'] })}
            >
              <option value="partial">Partial Cut (GS V 1)</option>
              <option value="full">Full Cut (GS V 0)</option>
            </select>
          </label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={handleSaveConfig}>Simpan</button>
            <button disabled={busy} onClick={handleTestCut}>Test Cut Epson</button>
            <button onClick={handleDownloadBackup}>Export Backup JSON</button>
          </div>
        </section>
      )}
    </div>
  );
}

export default App;