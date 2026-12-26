import { useMemo, useState, type FormEvent } from 'react';
import type { Category, Order, OrderItem, PosConfig, PrinterRoute, Product, UserAccount } from './db/schema';
import {
  exportBackupJson,
  generateOrderNumber,
  getCategories,
  getConfig,
  getOrderItemsByOrderId,
  getOrders,
  getPrinterRoutes,
  getProducts,
  getSessionUser,
  getUsers,
  initLocalDatabase,
  saveCategories,
  saveConfig,
  saveOrderTransaction,
  savePrinterRoutes,
  saveProducts,
  saveUsers,
  setSessionUser,
} from './db/storage';
import { buildEscPosReceipt, buildEscPosTestCut } from './printer/escpos';
import { listPairedBluetoothDevices, printRawBytes, type PairedBluetoothDevice } from './printer/transport';

interface CartLine {
  key: string;
  product: Product;
  variantNote: string;
  qty: number;
}

type AdminSection = 'products' | 'categories' | 'printers' | 'users' | 'settings';
const QUICK_VARIANTS = ['Standard', 'Hot', 'Iced', 'Less Ice', '250ml', '1L'];
const emptyProduct = { sku: '', name: '', category: '', base_price: 0 };

function formatIdr(value: number): string {
  return 'Rp' + Math.round(value).toLocaleString('id-ID');
}

function createId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}`;
}

function slugify(value: string): string {
  return value.trim().toLocaleLowerCase('id-ID').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function initialRoute(config: PosConfig): PrinterRoute {
  return {
    id: createId('route'), name: 'Kasir', transport: config.printer_transport === 'bluetooth' ? 'bluetooth' : 'lan',
    address: config.printer_ip, port: config.printer_port, paper_width_mm: config.paper_width_mm,
    cut_mode: config.cut_mode, feed_lines: config.feed_lines, prints_receipt: true, category_ids: [],
  };
}

export function App() {
  const [boot] = useState(() => {
    initLocalDatabase();
    return true;
  });
  void boot;
  const [config, setConfig] = useState<PosConfig>(() => getConfig());
  const [products, setProducts] = useState<Product[]>(() => getProducts());
  const [categories, setCategories] = useState<Category[]>(() => getCategories());
  const [routes, setRoutes] = useState<PrinterRoute[]>(() => getPrinterRoutes());
  const [users, setUsers] = useState<UserAccount[]>(() => getUsers());
  const [orders, setOrders] = useState<Order[]>(() => getOrders());
  const [session, setSession] = useState<UserAccount | null>(() => getSessionUser());
  const [tab, setTab] = useState<'pos' | 'orders' | 'admin'>('pos');
  const [adminSection, setAdminSection] = useState<AdminSection>('products');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [selectedVariant, setSelectedVariant] = useState('Standard');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'qris' | 'transfer'>('cash');
  const [paidInput, setPaidInput] = useState('50000');
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [pairedDevices, setPairedDevices] = useState<PairedBluetoothDevice[]>([]);

  const [loginName, setLoginName] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [productDraft, setProductDraft] = useState(emptyProduct);
  const [editingProductId, setEditingProductId] = useState<number | null>(null);
  const [categoryName, setCategoryName] = useState('');
  const [userDraft, setUserDraft] = useState({ username: '', display_name: '', password: '', role: 'cashier' as UserAccount['role'] });
  const [editingUserId, setEditingUserId] = useState<string | null>(null);

  const activeProducts = products.filter((product) => product.is_active === 1);
  const visibleProducts = useMemo(
    () => activeProducts.filter((product) => categoryFilter === 'all' || product.category === categoryFilter),
    [activeProducts, categoryFilter]
  );
  const subtotal = cart.reduce((sum, line) => sum + line.product.base_price * line.qty, 0);
  const tax = Math.round(subtotal * config.tax_percent / 100);
  const total = subtotal + tax;
  const paidAmount = paymentMethod === 'cash' ? Math.max(0, Number(paidInput) || 0) : total;
  const changeAmount = Math.max(0, paidAmount - total);
  const dailySales = orders.filter((order) => order.status === 'paid').reduce((sum, order) => sum + order.total, 0);

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const user = users.find((candidate) => candidate.username.toLowerCase() === loginName.trim().toLowerCase() && candidate.password === loginPassword);
    if (!user) {
      setStatusMsg('Username atau password salah.');
      return;
    }
    setSessionUser(user);
    setSession(user);
    setStatusMsg(`Selamat datang, ${user.display_name}.`);
    setLoginPassword('');
  }

  function logout() {
    setSessionUser(null);
    setSession(null);
    setCart([]);
    setTab('pos');
  }

  function addToCart(product: Product) {
    const variantNote = selectedVariant;
    const key = `${product.id}::${variantNote}`;
    setCart((current) => {
      const found = current.find((line) => line.key === key);
      return found
        ? current.map((line) => line.key === key ? { ...line, qty: line.qty + 1 } : line)
        : [...current, { key, product, variantNote, qty: 1 }];
    });
  }

  function updateQty(key: string, delta: number) {
    setCart((current) => current.map((line) => line.key === key ? { ...line, qty: line.qty + delta } : line).filter((line) => line.qty > 0));
  }

  function getItemCategory(item: OrderItem): string {
    return item.category ?? products.find((product) => product.id === item.product_id)?.category ?? '';
  }

  async function printOrder(order: Order, items: OrderItem[], isReprint = false) {
    const reports: string[] = [];
    const destinations = routes.filter((route) => route.prints_receipt || items.some((item) => route.category_ids.includes(getItemCategory(item))));
    const usedRoutes = destinations.length ? destinations : [initialRoute(config)];
    for (const route of usedRoutes) {
      const stationItems = route.prints_receipt ? items : items.filter((item) => route.category_ids.includes(getItemCategory(item)));
      if (!stationItems.length) continue;
      const routeConfig: PosConfig = {
        ...config,
        printer_transport: route.transport,
        printer_ip: route.address,
        printer_port: route.port,
        paper_width_mm: route.paper_width_mm,
        cut_mode: route.cut_mode,
        feed_lines: route.feed_lines,
      };
      const raw = buildEscPosReceipt({
        config: routeConfig, order, items: stationItems, isReprint,
        ticketTitle: route.prints_receipt ? undefined : route.name,
        includeTotals: route.prints_receipt,
      });
      const result = await printRawBytes(routeConfig, raw, route);
      reports.push(`${route.name}: ${result.message}`);
    }
    return reports.length ? reports.join(' | ') : 'Tidak ada rute printer yang cocok dengan kategori item.';
  }

  async function checkout() {
    if (!cart.length || busy) return;
    if (paymentMethod === 'cash' && paidAmount < total) {
      setStatusMsg('Nominal tunai kurang dari total.');
      return;
    }
    setBusy(true);
    try {
      const orderId = crypto.randomUUID?.() ?? String(Date.now());
      const order: Order = {
        id: orderId, order_number: generateOrderNumber(orders.length), member_id: null,
        subtotal, discount: 0, tax, total, payment_method: paymentMethod,
        paid_amount: paidAmount, change_amount: changeAmount, status: 'paid', created_at: new Date().toISOString(),
      };
      const items: OrderItem[] = cart.map((line, index) => ({
        id: `${orderId}-${index + 1}`, order_id: orderId, product_id: line.product.id,
        product_name: line.product.name, category: line.product.category, variant_note: line.variantNote,
        qty: line.qty, unit_price: line.product.base_price, line_total: line.product.base_price * line.qty,
      }));
      saveOrderTransaction(order, items);
      setOrders(getOrders());
      const printReport = await printOrder(order, items);
      setCart([]);
      setStatusMsg(`Order ${order.order_number} tersimpan. ${printReport}`);
    } catch (error) {
      setStatusMsg(`Order gagal diproses: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function reprint(order: Order) {
    setBusy(true);
    try {
      setStatusMsg(`Reprint ${order.order_number}: ${await printOrder(order, getOrderItemsByOrderId(order.id), true)}`);
    } finally {
      setBusy(false);
    }
  }

  function saveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sku = productDraft.sku.trim();
    const name = productDraft.name.trim();
    if (!sku || !name || !productDraft.category || productDraft.base_price < 0) return;
    if (products.some((product) => product.sku.toLowerCase() === sku.toLowerCase() && product.id !== editingProductId)) {
      setStatusMsg('SKU sudah dipakai menu lain.');
      return;
    }
    const updated = editingProductId === null
      ? [...products, { ...productDraft, id: Math.max(0, ...products.map((product) => product.id)) + 1, sku, name, is_active: 1 }]
      : products.map((product) => product.id === editingProductId ? { ...product, ...productDraft, sku, name } : product);
    setProducts(updated);
    saveProducts(updated);
    setProductDraft({ ...emptyProduct, category: categories[0]?.id ?? '' });
    setEditingProductId(null);
    setStatusMsg(editingProductId === null ? 'Menu ditambahkan.' : 'Menu diperbarui.');
  }

  function editProduct(product: Product) {
    setEditingProductId(product.id);
    setProductDraft({ sku: product.sku, name: product.name, category: product.category, base_price: product.base_price });
  }

  function deleteProduct(product: Product) {
    if (!window.confirm(`Hapus menu ${product.name}?`)) return;
    const updated = products.filter((candidate) => candidate.id !== product.id);
    setProducts(updated);
    saveProducts(updated);
    setCart((current) => current.filter((line) => line.product.id !== product.id));
    setStatusMsg('Menu dihapus.');
  }

  function addCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = categoryName.trim();
    const id = slugify(name);
    if (!name || !id) return;
    if (categories.some((category) => category.id === id || category.name.toLowerCase() === name.toLowerCase())) {
      setStatusMsg('Kategori sudah ada.');
      return;
    }
    const updated = [...categories, { id, name }];
    setCategories(updated);
    saveCategories(updated);
    setCategoryName('');
    setProductDraft((draft) => draft.category ? draft : { ...draft, category: id });
    setStatusMsg('Kategori ditambahkan.');
  }

  function renameCategory(category: Category) {
    const name = window.prompt('Nama kategori baru:', category.name)?.trim();
    if (!name || name === category.name) return;
    if (categories.some((candidate) => candidate.id !== category.id && candidate.name.toLowerCase() === name.toLowerCase())) {
      setStatusMsg('Nama kategori sudah ada.');
      return;
    }
    const updated = categories.map((candidate) => candidate.id === category.id ? { ...candidate, name } : candidate);
    setCategories(updated);
    saveCategories(updated);
  }

  function deleteCategory(category: Category) {
    if (products.some((product) => product.category === category.id)) {
      setStatusMsg('Pindahkan atau hapus menu di kategori ini sebelum menghapus kategori.');
      return;
    }
    if (!window.confirm(`Hapus kategori ${category.name}?`)) return;
    const updated = categories.filter((candidate) => candidate.id !== category.id);
    setCategories(updated);
    saveCategories(updated);
    const nextRoutes = routes.map((route) => ({ ...route, category_ids: route.category_ids.filter((id) => id !== category.id) }));
    setRoutes(nextRoutes);
    savePrinterRoutes(nextRoutes);
  }

  function saveUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const username = userDraft.username.trim();
    const displayName = userDraft.display_name.trim();
    if (!username || !displayName || (!editingUserId && !userDraft.password)) return;
    if (users.some((user) => user.username.toLowerCase() === username.toLowerCase() && user.id !== editingUserId)) {
      setStatusMsg('Username sudah digunakan.');
      return;
    }
    const next = editingUserId
      ? users.map((user) => user.id === editingUserId ? { ...user, username, display_name: displayName, role: userDraft.role, ...(userDraft.password ? { password: userDraft.password } : {}) } : user)
      : [...users, { id: createId('user'), username, display_name: displayName, password: userDraft.password, role: userDraft.role }];
    setUsers(next);
    saveUsers(next);
    if (session && editingUserId === session.id) {
      const updatedSession = next.find((user) => user.id === session.id) ?? null;
      setSession(updatedSession);
      setSessionUser(updatedSession);
    }
    setUserDraft({ username: '', display_name: '', password: '', role: 'cashier' });
    setEditingUserId(null);
    setStatusMsg('Akun login disimpan.');
  }

  function removeUser(user: UserAccount) {
    if (user.id === session?.id) {
      setStatusMsg('Akun yang sedang dipakai tidak dapat dihapus.');
      return;
    }
    if (user.role === 'admin' && users.filter((candidate) => candidate.role === 'admin').length <= 1) {
      setStatusMsg('Minimal harus ada satu akun admin.');
      return;
    }
    if (!window.confirm(`Hapus akun ${user.username}?`)) return;
    const next = users.filter((candidate) => candidate.id !== user.id);
    setUsers(next);
    saveUsers(next);
  }

  function saveRoutes(next: PrinterRoute[]) {
    setRoutes(next);
    savePrinterRoutes(next);
  }

  function addRoute() {
    saveRoutes([...routes, {
      id: createId('route'), name: `Stasiun ${routes.length + 1}`, transport: 'bluetooth', address: '', port: 9100,
      paper_width_mm: config.paper_width_mm, cut_mode: config.cut_mode, feed_lines: 4,
      prints_receipt: false, category_ids: [],
    }]);
  }

  function downloadBackup() {
    const url = URL.createObjectURL(new Blob([exportBackupJson()], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `lagota-pos-backup-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setStatusMsg('Backup JSON berhasil diunduh.');
  }

  async function testRoute(route: PrinterRoute) {
    setBusy(true);
    try {
      const routeConfig: PosConfig = { ...config, printer_transport: route.transport, printer_ip: route.address, printer_port: route.port, paper_width_mm: route.paper_width_mm, cut_mode: route.cut_mode, feed_lines: route.feed_lines };
      const result = await printRawBytes(routeConfig, buildEscPosTestCut(routeConfig), route);
      setStatusMsg(`${route.name}: ${result.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function loadPairedDevices() {
    try {
      const devices = await listPairedBluetoothDevices();
      setPairedDevices(devices);
      setStatusMsg(devices.length ? `${devices.length} perangkat Bluetooth terpasang ditemukan.` : 'Belum ada perangkat Bluetooth terpasang. Pair printer lewat pengaturan Bluetooth HP.');
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : String(error));
    }
  }

  if (!session) {
    return (
      <main className="login-screen">
        <form className="login-card" onSubmit={login}>
          <div className="brand-mark">L</div>
          <p className="eyebrow">LAGOTA CAFE & ROASTERY</p>
          <h1>Masuk ke POS</h1>
          <p className="muted">Login lokal tetap tersedia saat perangkat offline.</p>
          {statusMsg && <div className="notice">{statusMsg}</div>}
          <label>Username<input autoComplete="username" value={loginName} onChange={(event) => setLoginName(event.target.value)} required /></label>
          <label>Password<input type="password" autoComplete="current-password" value={loginPassword} onChange={(event) => setLoginPassword(event.target.value)} required /></label>
          <button className="primary wide" type="submit">Masuk</button>
          <small className="muted">Admin awal: admin / admin123. Ubah password melalui menu Admin → Pengguna.</small>
        </form>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark small">L</span><div><strong>Lagota</strong><small>Cafe POS</small></div></div>
        <div className="side-label">WORKSPACE</div>
        <nav className="side-nav">
          <button className={tab === 'pos' ? 'active' : ''} onClick={() => setTab('pos')}><span>◫</span> Kasir</button>
          <button className={tab === 'orders' ? 'active' : ''} onClick={() => setTab('orders')}><span>▤</span> Riwayat order</button>
          {session.role === 'admin' && <button className={tab === 'admin' ? 'active' : ''} onClick={() => setTab('admin')}><span>⚙</span> Admin</button>}
        </nav>
        <div className="sidebar-bottom"><div className="user-chip"><div className="avatar">{session.display_name.slice(0, 1).toUpperCase()}</div><div><strong>{session.display_name}</strong><small>{session.role === 'admin' ? 'Administrator' : 'Kasir'}</small></div></div><button className="quiet wide" onClick={logout}>Keluar</button></div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div><p className="eyebrow">{config.outlet_name}</p><h1>{tab === 'pos' ? 'Kasir' : tab === 'orders' ? 'Riwayat order' : 'Panel admin'}</h1></div>
          <div className="sales-pill"><span>Penjualan tersimpan</span><strong>{formatIdr(dailySales)}</strong></div>
        </header>
        {statusMsg && <div className="notice app-notice"><span>{statusMsg}</span><button aria-label="Tutup" onClick={() => setStatusMsg('')}>×</button></div>}

        {tab === 'pos' && (
          <div className="pos-layout">
            <section className="catalog-panel">
              <div className="section-heading"><div><p className="eyebrow">MENU</p><h2>Pilih pesanan</h2></div><span className="muted">{visibleProducts.length} menu tersedia</span></div>
              <div className="filter-row"><button className={categoryFilter === 'all' ? 'filter active' : 'filter'} onClick={() => setCategoryFilter('all')}>Semua</button>{categories.map((category) => <button className={categoryFilter === category.id ? 'filter active' : 'filter'} key={category.id} onClick={() => setCategoryFilter(category.id)}>{category.name}</button>)}</div>
              <div className="variant-row"><span>Varian cepat</span>{QUICK_VARIANTS.map((variant) => <button className={selectedVariant === variant ? 'variant active' : 'variant'} key={variant} onClick={() => setSelectedVariant(variant)}>{variant}</button>)}</div>
              <div className="product-grid">{visibleProducts.map((product) => <button className="product-card" key={product.id} onClick={() => addToCart(product)}><span className="product-icon">{product.name.slice(0, 1).toUpperCase()}</span><span className="product-name">{product.name}</span><small>{categories.find((category) => category.id === product.category)?.name ?? product.category}</small><strong>{formatIdr(product.base_price)}</strong><span className="add-indicator">+</span></button>)}</div>
              {!visibleProducts.length && <div className="empty-state">Belum ada menu aktif di kategori ini.</div>}
            </section>

            <aside className="cart-panel">
              <div className="section-heading"><div><p className="eyebrow">TRANSAKSI BARU</p><h2>Keranjang</h2></div><span className="count-badge">{cart.reduce((sum, item) => sum + item.qty, 0)}</span></div>
              <div className="cart-lines">{cart.length ? cart.map((line) => <div className="cart-line" key={line.key}><div className="cart-item-main"><strong>{line.product.name}</strong><small>{line.variantNote} · {formatIdr(line.product.base_price)}</small></div><div className="qty-control"><button onClick={() => updateQty(line.key, -1)}>−</button><span>{line.qty}</span><button onClick={() => updateQty(line.key, 1)}>+</button></div></div>) : <div className="cart-empty"><span>＋</span><strong>Keranjang masih kosong</strong><small>Pilih menu untuk mulai transaksi.</small></div>}</div>
              <div className="totals"><div><span>Subtotal</span><strong>{formatIdr(subtotal)}</strong></div><div><span>Pajak ({config.tax_percent}%)</span><strong>{formatIdr(tax)}</strong></div><div className="grand-total"><span>Total</span><strong>{formatIdr(total)}</strong></div></div>
              <label className="field-label">Metode pembayaran<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}><option value="cash">Tunai</option><option value="qris">QRIS</option><option value="transfer">Transfer</option></select></label>
              {paymentMethod === 'cash' && <div className="cash-field"><label className="field-label">Uang diterima<input type="number" min="0" value={paidInput} onChange={(event) => setPaidInput(event.target.value)} /></label><div className="change-line"><span>Kembalian</span><strong>{formatIdr(changeAmount)}</strong></div></div>}
              <button className="primary checkout-button" disabled={!cart.length || busy} onClick={checkout}>{busy ? 'Memproses printer…' : 'Bayar & cetak semua bill'}<span>→</span></button>
              <small className="print-hint">Bill kasir dan stasiun kategori tercetak dalam satu transaksi.</small>
            </aside>
          </div>
        )}

        {tab === 'orders' && <section className="content-card"><div className="section-heading"><div><p className="eyebrow">TRANSAKSI LOKAL</p><h2>Order tersimpan</h2></div><span className="count-badge">{orders.length}</span></div><div className="table-wrap"><table><thead><tr><th>No. order</th><th>Waktu</th><th>Bayar</th><th>Total</th><th></th></tr></thead><tbody>{orders.map((order) => <tr key={order.id}><td><strong>{order.order_number}</strong></td><td>{new Date(order.created_at).toLocaleString('id-ID')}</td><td>{order.payment_method.toUpperCase()}</td><td>{formatIdr(order.total)}</td><td><button className="small-button" disabled={busy} onClick={() => reprint(order)}>Cetak ulang</button></td></tr>)}</tbody></table></div>{!orders.length && <div className="empty-state">Belum ada transaksi.</div>}</section>}

        {tab === 'admin' && session.role === 'admin' && (
          <div className="admin-layout"><nav className="admin-nav">{([['products', 'Menu'], ['categories', 'Kategori'], ['printers', 'Rute bill'], ['users', 'Pengguna'], ['settings', 'Struk & POS']] as [AdminSection, string][]).map(([key, label]) => <button className={adminSection === key ? 'active' : ''} key={key} onClick={() => setAdminSection(key)}>{label}<span>›</span></button>)}</nav>
            <section className="admin-content">
              {adminSection === 'products' && <><div className="section-heading"><div><p className="eyebrow">KATALOG</p><h2>Kelola menu</h2></div></div><form className="form-grid product-form" onSubmit={saveProduct}><label>Nama menu<input value={productDraft.name} onChange={(event) => setProductDraft({ ...productDraft, name: event.target.value })} required /></label><label>SKU<input value={productDraft.sku} onChange={(event) => setProductDraft({ ...productDraft, sku: event.target.value })} required /></label><label>Kategori<select value={productDraft.category} onChange={(event) => setProductDraft({ ...productDraft, category: event.target.value })} required><option value="">Pilih kategori</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label><label>Harga<input type="number" min="0" value={productDraft.base_price} onChange={(event) => setProductDraft({ ...productDraft, base_price: Number(event.target.value) })} required /></label><div className="form-actions"><button className="primary" type="submit">{editingProductId ? 'Simpan perubahan' : 'Tambah menu'}</button>{editingProductId && <button type="button" className="quiet" onClick={() => { setEditingProductId(null); setProductDraft({ ...emptyProduct, category: categories[0]?.id ?? '' }); }}>Batal</button>}</div></form><div className="table-wrap"><table><thead><tr><th>Menu</th><th>Kategori</th><th>Harga</th><th>Aksi</th></tr></thead><tbody>{products.map((product) => <tr key={product.id}><td><strong>{product.name}</strong><small className="table-sub">{product.sku}</small></td><td>{categories.find((category) => category.id === product.category)?.name ?? product.category}</td><td>{formatIdr(product.base_price)}</td><td><div className="row-actions"><button className="small-button" onClick={() => editProduct(product)}>Ubah</button><button className="small-button danger" onClick={() => deleteProduct(product)}>Hapus</button></div></td></tr>)}</tbody></table></div></>}

              {adminSection === 'categories' && <><div className="section-heading"><div><p className="eyebrow">KATALOG</p><h2>Kategori menu</h2></div></div><form className="inline-form" onSubmit={addCategory}><label>Nama kategori<input value={categoryName} onChange={(event) => setCategoryName(event.target.value)} placeholder="Contoh: Pastry" required /></label><button className="primary">Tambah kategori</button></form><div className="stack-list">{categories.map((category) => <div className="stack-row" key={category.id}><div><strong>{category.name}</strong><small>{products.filter((product) => product.category === category.id).length} menu</small></div><div className="row-actions"><button className="small-button" onClick={() => renameCategory(category)}>Ubah nama</button><button className="small-button danger" onClick={() => deleteCategory(category)}>Hapus</button></div></div>)}</div></>}

              {adminSection === 'printers' && <><div className="section-heading"><div><p className="eyebrow">CETAK SEKALI KIRIM</p><h2>Rute bill & printer</h2></div><button className="primary" onClick={addRoute}>＋ Tambah stasiun</button></div><p className="muted admin-help">Satu checkout mengirim struk kasir dan tiket kategori ke semua stasiun yang cocok. Pasangkan printer dari pengaturan Bluetooth HP, lalu pilih printer terpasang di sini.</p><div className="route-list">{routes.map((route) => <article className="route-card" key={route.id}><div className="route-title"><label>Nama stasiun<input value={route.name} onChange={(event) => saveRoutes(routes.map((candidate) => candidate.id === route.id ? { ...candidate, name: event.target.value } : candidate))} /></label><button className="small-button danger" onClick={() => { if (routes.length === 1) { setStatusMsg('Minimal perlu satu rute printer.'); return; } saveRoutes(routes.filter((candidate) => candidate.id !== route.id)); }}>Hapus rute</button></div><div className="form-grid route-fields"><label>Koneksi<select value={route.transport} onChange={(event) => saveRoutes(routes.map((candidate) => candidate.id === route.id ? { ...candidate, transport: event.target.value as PrinterRoute['transport'] } : candidate))}><option value="bluetooth">Bluetooth SPP bawaan HP</option><option value="lan">LAN / Wi-Fi TCP</option></select></label>{route.transport === 'bluetooth' ? <><label>Printer Bluetooth terpasang<select value={route.address} onChange={(event) => saveRoutes(routes.map((candidate) => candidate.id === route.id ? { ...candidate, address: event.target.value } : candidate))}><option value="">Pilih printer dari HP</option>{pairedDevices.map((device) => <option key={device.address} value={device.address}>{device.name} · {device.address}</option>)}</select></label><div className="route-device-action"><button className="small-button" onClick={loadPairedDevices}>Muat perangkat dari HP</button>{route.address && <small>Tersimpan: {route.address}</small>}</div></> : <><label>IP printer<input value={route.address} placeholder="192.168.1.200" onChange={(event) => saveRoutes(routes.map((candidate) => candidate.id === route.id ? { ...candidate, address: event.target.value } : candidate))} /></label><label>Port TCP<input type="number" value={route.port} onChange={(event) => saveRoutes(routes.map((candidate) => candidate.id === route.id ? { ...candidate, port: Number(event.target.value) || 9100 } : candidate))} /></label></>}</div><label className="check-row"><input type="checkbox" checked={route.prints_receipt} onChange={(event) => saveRoutes(routes.map((candidate) => candidate.id === route.id ? { ...candidate, prints_receipt: event.target.checked } : candidate))} /> Cetak struk penuh kasir</label><div className="category-checks"><strong>Kirim kategori ke stasiun ini</strong><div>{categories.map((category) => <label className="check-row" key={category.id}><input type="checkbox" checked={route.category_ids.includes(category.id)} onChange={(event) => saveRoutes(routes.map((candidate) => candidate.id === route.id ? { ...candidate, category_ids: event.target.checked ? [...candidate.category_ids, category.id] : candidate.category_ids.filter((id) => id !== category.id) } : candidate))} />{category.name}</label>)}</div></div><button className="small-button" disabled={busy || !route.address.trim()} onClick={() => testRoute(route)}>Tes printer</button></article>)}</div></>}

              {adminSection === 'users' && <><div className="section-heading"><div><p className="eyebrow">AKSES LOKAL</p><h2>Akun pengguna</h2></div></div><p className="muted admin-help">Akun tersimpan di perangkat ini. Ubah password admin awal sebelum dipakai operasional.</p><form className="form-grid user-form" onSubmit={saveUser}><label>Nama tampilan<input value={userDraft.display_name} onChange={(event) => setUserDraft({ ...userDraft, display_name: event.target.value })} required /></label><label>Username<input value={userDraft.username} onChange={(event) => setUserDraft({ ...userDraft, username: event.target.value })} required /></label><label>{editingUserId ? 'Password baru (kosongkan jika tetap)' : 'Password'}<input type="password" value={userDraft.password} onChange={(event) => setUserDraft({ ...userDraft, password: event.target.value })} required={!editingUserId} /></label><label>Peran<select value={userDraft.role} onChange={(event) => setUserDraft({ ...userDraft, role: event.target.value as UserAccount['role'] })}><option value="cashier">Kasir</option><option value="admin">Admin</option></select></label><div className="form-actions"><button className="primary">{editingUserId ? 'Simpan akun' : 'Tambah user'}</button>{editingUserId && <button type="button" className="quiet" onClick={() => { setEditingUserId(null); setUserDraft({ username: '', display_name: '', password: '', role: 'cashier' }); }}>Batal</button>}</div></form><div className="stack-list">{users.map((user) => <div className="stack-row" key={user.id}><div className="user-summary"><div className="avatar">{user.display_name.slice(0, 1).toUpperCase()}</div><div><strong>{user.display_name}{user.id === session.id ? ' (Anda)' : ''}</strong><small>{user.username} · {user.role === 'admin' ? 'Admin' : 'Kasir'}</small></div></div><div className="row-actions"><button className="small-button" onClick={() => { setEditingUserId(user.id); setUserDraft({ username: user.username, display_name: user.display_name, password: '', role: user.role }); }}>Ubah login</button><button className="small-button danger" onClick={() => removeUser(user)}>Hapus</button></div></div>)}</div></>}

              {adminSection === 'settings' && <><div className="section-heading"><div><p className="eyebrow">PENGATURAN</p><h2>Struk & POS</h2></div></div><div className="form-grid settings-form"><label>Nama outlet<input value={config.outlet_name} onChange={(event) => setConfig({ ...config, outlet_name: event.target.value })} /></label><label>Alamat outlet<input value={config.outlet_address} onChange={(event) => setConfig({ ...config, outlet_address: event.target.value })} /></label><label>Header struk<input value={config.receipt_header} onChange={(event) => setConfig({ ...config, receipt_header: event.target.value })} /></label><label>Footer struk<input value={config.receipt_footer} onChange={(event) => setConfig({ ...config, receipt_footer: event.target.value })} /></label><label>Pajak (%)<input type="number" min="0" value={config.tax_percent} onChange={(event) => setConfig({ ...config, tax_percent: Number(event.target.value) })} /></label><label>Lebar default<select value={config.paper_width_mm} onChange={(event) => setConfig({ ...config, paper_width_mm: Number(event.target.value) as 58 | 80 })}><option value={58}>58 mm</option><option value={80}>80 mm</option></select></label><label>Auto-cut default<select value={config.cut_mode} onChange={(event) => setConfig({ ...config, cut_mode: event.target.value as PosConfig['cut_mode'] })}><option value="partial">Partial cut (GS V 1)</option><option value="full">Full cut (GS V 0)</option></select></label><label>Feed sebelum cut<input type="number" min="2" max="8" value={config.feed_lines} onChange={(event) => setConfig({ ...config, feed_lines: Number(event.target.value) })} /></label></div><div className="form-actions settings-actions"><button className="primary" onClick={() => { saveConfig(config); setStatusMsg('Pengaturan struk tersimpan.'); }}>Simpan pengaturan</button><button className="quiet" onClick={downloadBackup}>Export backup JSON</button></div></>}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
