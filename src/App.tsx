import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import type {
  Category,
  CategoryType,
  InventoryItem,
  Order,
  OrderItem,
  PosConfig,
  PrinterRoute,
  Product,
  ReceiptAlignment,
  ReceiptSectionSettings,
  RecipeIngredient,
  TaxItem,
  UiLabels,
  UserAccount,
  TaxProfile,
} from './db/schema';
import {
  DEFAULT_ROUTE_RECEIPT_STYLE,
  DEFAULT_UI_LABELS,
  adjustInventoryForOrderItems,
  applyLanSnapshotMerge,
  buildLanSnapshot,
  deleteOrder,
  exportBackupJson,
  exportBytesToFile,
  generateOrderNumber,
  getCategories,
  getConfig,
  getInventory,
  getOrderItemsByOrderId,
  getOrders,
  getPrinterRoutes,
  getProducts,
  getSessionUser,
  getSyncConfig,
  getUsers,
  importBackupJson,
  initLocalDatabase,
  pullLanSnapshot,
  pushLanSnapshot,
  resetSalesData,
  resetSettingsToDefaults,
  restoreOrder,
  saveCategories,
  saveConfig,
  saveInventory,
  saveOrderTransaction,
  savePrinterRoutes,
  saveProducts,
  saveSyncConfig,
  saveUsers,
  setSessionUser,
  updateOrderItems,
  updateOrderStatus,
  updateOrderTransaction,
  type LanSyncConfig,
} from './db/storage';
import { buildEscPosReceipt, buildEscPosTestCut, rasterizeReceiptLogo } from './printer/escpos';
import { listPairedBluetoothDevices, printRawBytes, type PairedBluetoothDevice } from './printer/transport';

interface CartLine {
  key: string;
  product: Product;
  variantNote: string;
  note: string;
  qty: number;
  sent_qty_by_route?: Record<string, number>;
}

type ItemSendMode = 'pending' | 'all';
type AdminSection = 'products' | 'categories' | 'storage' | 'printers' | 'users' | 'settings' | 'maintenance';
type ReceiptSectionName = 'header' | 'order_info' | 'items' | 'totals' | 'footer';

const emptyProduct = { sku: '', name: '', category: '', category_type_id: '', base_price: 0 };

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
    id: createId('route'),
    name: 'Kasir',
    transport: config.printer_transport === 'bluetooth' ? 'bluetooth' : 'lan',
    address: config.printer_ip,
    port: config.printer_port,
    paper_width_mm: config.paper_width_mm,
    cut_mode: config.cut_mode,
    feed_lines: config.feed_lines,
    prints_receipt: true,
    category_ids: [],
  };
}

export function App() {
  useEffect(() => {
    initLocalDatabase();
    const cleanupTimer = window.setInterval(() => setOrders(getOrders()), 60_000);
    return () => window.clearInterval(cleanupTimer);
  }, []);

  const [config, setConfig] = useState<PosConfig>(() => getConfig());
  const [products, setProducts] = useState<Product[]>(() => getProducts());
  const [categories, setCategories] = useState<Category[]>(() => getCategories());
  const [routes, setRoutes] = useState<PrinterRoute[]>(() => getPrinterRoutes());
  const [users, setUsers] = useState<UserAccount[]>(() => getUsers());
  const [orders, setOrders] = useState<Order[]>(() => getOrders());
  const [inventory, setInventory] = useState<InventoryItem[]>(() => getInventory());
  const [syncConfig, setSyncConfig] = useState<LanSyncConfig>(() => getSyncConfig());
  const [inventoryDraft, setInventoryDraft] = useState({ name: '', unit: 'pcs', stock: 0, min_stock: 5 });
  const [editingInventoryId, setEditingInventoryId] = useState<string | null>(null);
  const [productRecipe, setProductRecipe] = useState<RecipeIngredient[]>([]);

  const labels: UiLabels = { ...DEFAULT_UI_LABELS, ...(config.ui_labels ?? {}) };
  const setLabel = (key: keyof UiLabels, value: string) => {
    setConfig((current) => ({
      ...current,
      ui_labels: { ...DEFAULT_UI_LABELS, ...(current.ui_labels ?? {}), [key]: value },
    }));
  };

  const [taxProfileDraft, setTaxProfileDraft] = useState<{
    name: string;
    items: { id: string; name: string; percent: number }[];
  }>({
    name: '',
    items: [{ id: createId('tax-item'), name: 'PPN', percent: 10 }],
  });
  const [selectedTaxProfileId, setSelectedTaxProfileId] = useState<string>(() => {
    const cfg = getConfig();
    return cfg.active_tax_profile_id ?? cfg.tax_profiles?.[0]?.id ?? '';
  });

  const [session, setSession] = useState<UserAccount | null>(() => getSessionUser());
  const [tab, setTab] = useState<'pos' | 'orders' | 'report' | 'sync' | 'admin'>('pos');
  const [adminSection, setAdminSection] = useState<AdminSection>('products');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [pendingAdd, setPendingAdd] = useState<{
    product: Product;
    qty: number;
    note: string;
  } | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'qris' | 'transfer'>('cash');
  const [paidInput, setPaidInput] = useState('50000');
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [pairedDevices, setPairedDevices] = useState<PairedBluetoothDevice[]>([]);
  const [openBillPrint, setOpenBillPrint] = useState<{ orderId: string; routeIds: string[]; itemMode: ItemSendMode } | null>(null);
  const [reprintPrint, setReprintPrint] = useState<{ orderId: string; routeIds: string[]; itemMode: ItemSendMode } | null>(null);
  const [paymentPrint, setPaymentPrint] = useState<{ routeIds: string[]; itemMode: ItemSendMode } | null>(null);

  const [loginName, setLoginName] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [productDraft, setProductDraft] = useState(emptyProduct);
  const [productImage, setProductImage] = useState('');
  const [editingProductId, setEditingProductId] = useState<number | null>(null);
  const [categoryName, setCategoryName] = useState('');
  const [categoryImage, setCategoryImage] = useState('');
  const [categoryTypeDraft, setCategoryTypeDraft] = useState({ categoryId: '', name: '' });
  const [userDraft, setUserDraft] = useState({ username: '', display_name: '', password: '', role: 'cashier' as UserAccount['role'] });
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [discountMode, setDiscountMode] = useState<'amount' | 'percent'>('amount');
  const [discountInput, setDiscountInput] = useState('0');
  const [customerName, setCustomerName] = useState('');
  const [waiterName, setWaiterName] = useState('');
  const [reservationName, setReservationName] = useState('');
  const [activeBillId, setActiveBillId] = useState<string | null>(null);
  const [reportPeriod, setReportPeriod] = useState<'today' | 'week' | 'month' | 'all'>('today');
  const [taxDraft, setTaxDraft] = useState({ name: '', percent: 0 });
  const [customDraft, setCustomDraft] = useState({ name: '', price: 0, category: '', category_type_id: '', note: '' });

  const activeProducts = products.filter((product) => product.is_active === 1);
  const visibleProducts = useMemo(
    () =>
      activeProducts.filter(
        (product) =>
          (categoryFilter === 'all' || product.category === categoryFilter) &&
          (typeFilter === 'all' || product.category_type_id === typeFilter)
      ),
    [activeProducts, categoryFilter, typeFilter]
  );
  const selectedCategory = categories.find((category) => category.id === categoryFilter);
  const subtotal = cart.reduce((sum, line) => sum + line.product.base_price * line.qty, 0);
  const discountAmount = Math.min(
    subtotal,
    Math.max(0, discountMode === 'percent' ? (subtotal * (Number(discountInput) || 0)) / 100 : Number(discountInput) || 0)
  );
  const taxableSubtotal = Math.max(0, subtotal - discountAmount);
  const taxProfiles = config.tax_profiles ?? [];
  const selectedTaxProfile = taxProfiles.find((profile) => profile.id === selectedTaxProfileId);
  const activeTaxes: TaxItem[] = selectedTaxProfile
    ? selectedTaxProfile.items.map((item) => ({ ...item, enabled: true }))
    : (config.taxes ?? []).filter((tax) => tax.enabled);
  const taxTotal = activeTaxes.reduce((sum, tax) => sum + Math.round((taxableSubtotal * tax.percent) / 100), 0);
  const total = taxableSubtotal + taxTotal;
  const paidAmount = paymentMethod === 'cash' ? Math.max(0, Number(paidInput) || 0) : total;
  const changeAmount = Math.max(0, paidAmount - total);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const weekStart = new Date(todayStart);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  const monthStart = new Date(todayStart.getFullYear(), todayStart.getMonth(), 1);
  const reportStart = reportPeriod === 'today' ? todayStart : reportPeriod === 'week' ? weekStart : reportPeriod === 'month' ? monthStart : null;
  const reportOrders = orders.filter(
    (order) => order.cashier_user_id === session?.id && order.status === 'paid' && (!reportStart || new Date(order.paid_at ?? order.created_at) >= reportStart)
  );
  const activeOrders = orders.filter((order) => !order.deleted_at);
  const deletedOpenBills = orders.filter((order) => order.deleted_at && order.status === 'open');
  const openPrintOrder = openBillPrint ? orders.find((order) => order.id === openBillPrint.orderId) : undefined;
  const openPrintItems = openPrintOrder ? getOrderItemsByOrderId(openPrintOrder.id) : [];
  const openPrintRoutes = routes.filter(
    (route) => route.enabled !== false && (route.prints_receipt || openPrintItems.some((item) => route.category_ids.includes(getItemCategory(item))))
  );
  const reprintOrder = reprintPrint ? orders.find((order) => order.id === reprintPrint.orderId) : undefined;
  const reprintItems = reprintOrder ? getOrderItemsByOrderId(reprintOrder.id) : [];
  const reprintRoutes = routes.filter(
    (route) => route.enabled !== false && (route.prints_receipt || reprintItems.some((item) => route.category_ids.includes(getItemCategory(item))))
  );
  const paymentPrintRoutes = routes.filter(
    (route) => route.enabled !== false && (route.prints_receipt || cart.some((line) => route.category_ids.includes(line.product.category)))
  );
  const dailySales = orders
    .filter((order) => order.cashier_user_id === session?.id && order.status === 'paid' && new Date(order.paid_at ?? order.created_at) >= todayStart)
    .reduce((sum, order) => sum + order.total, 0);
  const reportCashSales = reportOrders.filter((order) => order.payment_method === 'cash').reduce((sum, order) => sum + order.total, 0);
  const reportNonCashSales = reportOrders.filter((order) => order.payment_method !== 'cash').reduce((sum, order) => sum + order.total, 0);

  async function handlePullSync() {
    if (!syncConfig.baseUrl.trim() || busy) return;
    setBusy(true);
    try {
      const snap = await pullLanSnapshot(syncConfig.baseUrl, syncConfig.pin);
      const merged = applyLanSnapshotMerge(snap);
      const nextCfg: LanSyncConfig = { ...syncConfig, lastSyncedAt: new Date().toISOString() };
      setSyncConfig(nextCfg);
      saveSyncConfig(nextCfg);
      setOrders(getOrders());
      setInventory(getInventory());
      setStatusMsg(`Tarik snapshot berhasil (${merged.mergedOrders} order, ${merged.mergedInventory} stok).`);
    } catch (error) {
      setStatusMsg(`Gagal tarik snapshot: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handlePushSync() {
    if (!syncConfig.baseUrl.trim() || busy) return;
    setBusy(true);
    try {
      const payload = buildLanSnapshot();
      await pushLanSnapshot(syncConfig.baseUrl, syncConfig.pin, payload);
      const nextCfg: LanSyncConfig = { ...syncConfig, lastSyncedAt: new Date().toISOString() };
      setSyncConfig(nextCfg);
      saveSyncConfig(nextCfg);
      setStatusMsg(`Kirim snapshot berhasil (${payload.orders.length} order, ${payload.inventory.length} stok).`);
    } catch (error) {
      setStatusMsg(`Gagal kirim snapshot: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleTwoWaySync() {
    if (!syncConfig.baseUrl.trim() || busy) return;
    setBusy(true);
    try {
      const snap = await pullLanSnapshot(syncConfig.baseUrl, syncConfig.pin);
      const merged = applyLanSnapshotMerge(snap);
      const payload = buildLanSnapshot();
      await pushLanSnapshot(syncConfig.baseUrl, syncConfig.pin, payload);
      const nextCfg: LanSyncConfig = { ...syncConfig, lastSyncedAt: new Date().toISOString() };
      setSyncConfig(nextCfg);
      saveSyncConfig(nextCfg);
      setOrders(getOrders());
      setInventory(getInventory());
      setStatusMsg(`Sync dua arah selesai (merge ${merged.mergedOrders} order, push ${payload.orders.length} order).`);
    } catch (error) {
      setStatusMsg(`Sync gagal: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function downloadSalesReport(period: 'today' | 'week' | 'month') {
    const cashier = session;
    if (!cashier) return;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    if (period === 'week') start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    if (period === 'month') start.setDate(1);
    const periodOrders = orders.filter(
      (order) =>
        order.cashier_user_id === cashier.id &&
        order.status === 'paid' &&
        new Date(order.paid_at ?? order.created_at) >= start
    );
    const columns = ['Tanggal', 'No. bill', 'Username login', 'Nama user', 'Metode pembayaran', 'Subtotal', 'Diskon', 'Pajak', 'Total'];
    const csvCell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
    const rows = periodOrders.map((order) => [
      new Date(order.paid_at ?? order.created_at).toLocaleString('id-ID'),
      order.order_number,
      order.cashier_username ?? cashier.username,
      order.cashier_name ?? cashier.display_name,
      order.payment_method.toUpperCase(),
      order.subtotal,
      order.discount,
      order.tax,
      order.total,
    ]);
    const csv = '\uFEFF' + [columns, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    const fileName = `rekap-${period}-${cashier.username.replace(/[^a-z0-9_-]/gi, '-')}-${new Date().toISOString().slice(0, 10)}.csv`;
    const bytes = new TextEncoder().encode(csv);
    try {
      const res = await exportBytesToFile({
        fileName,
        mimeType: 'text/csv;charset=utf-8',
        bytes,
      });
      setReportPeriod(period);
      setStatusMsg(`Laporan tersimpan di ${res.locationLabel}.`);
    } catch (error) {
      setStatusMsg(`Gagal menyimpan laporan: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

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
    setPendingAdd(null);
    setReprintPrint(null);
    setTab('pos');
  }

  function addToCart(product: Product) {
    setPendingAdd({
      product,
      qty: 1,
      note: '',
    });
  }

  function confirmAddToCart() {
    if (!pendingAdd) return;
    const { product, qty, note } = pendingAdd;
    const cleanQty = Math.max(1, Math.floor(qty || 1));
    const cleanNote = note.trim();
    const variantNote = '';
    const key = `${product.id}::${variantNote}::${cleanNote}`;

    setCart((current) => {
      const found = current.find((line) => line.key === key);
      return found
        ? current.map((line) => (line.key === key ? { ...line, qty: line.qty + cleanQty } : line))
        : [...current, { key, product, variantNote, note: cleanNote, qty: cleanQty }];
    });

    setPendingAdd(null);
  }

  function addTemporaryMenu(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = customDraft.name.trim();
    if (!name || !customDraft.category || customDraft.price < 0) return;
    const product: Product = {
      id: -Date.now(),
      sku: `TEMP-${Date.now()}`,
      name,
      category: customDraft.category,
      category_type_id: customDraft.category_type_id,
      base_price: Number(customDraft.price),
      is_active: 1,
    };
    setCart((current) => [...current, { key: createId('temp'), product, variantNote: 'Custom', note: customDraft.note.trim(), qty: 1 }]);
    setCustomDraft({ name: '', price: 0, category: customDraft.category, category_type_id: '', note: '' });
  }

  function saveTaxProfiles(nextProfiles: TaxProfile[], nextActiveId?: string) {
    const activeId = nextActiveId ?? (nextProfiles.some((p) => p.id === config.active_tax_profile_id) ? config.active_tax_profile_id : nextProfiles[0]?.id ?? '');
    const nextConfig: PosConfig = {
      ...config,
      tax_profiles: nextProfiles,
      active_tax_profile_id: activeId,
    };
    setConfig(nextConfig);
    saveConfig(nextConfig);
    if (activeId && !nextProfiles.some((p) => p.id === selectedTaxProfileId)) {
      setSelectedTaxProfileId(activeId);
    }
  }

  function addTaxProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = taxProfileDraft.name.trim();
    const cleanItems: TaxItem[] = taxProfileDraft.items
      .map((item) => ({
        id: item.id || createId('tax-item'),
        name: item.name.trim(),
        percent: Math.max(0, Number(item.percent) || 0),
        enabled: true,
      }))
      .filter((item) => item.name);
    if (!name || !cleanItems.length) return;
    const created: TaxProfile = {
      id: createId('tax-profile'),
      name,
      items: cleanItems,
      enabled: true,
    };
    const nextProfiles = [...taxProfiles, created];
    saveTaxProfiles(nextProfiles, created.id);
    setSelectedTaxProfileId(created.id);
    setTaxProfileDraft({
      name: '',
      items: [{ id: createId('tax-item'), name: 'PPN', percent: 10 }],
    });
    setStatusMsg(`Paket pajak "${name}" ditambahkan.`);
  }

  function updateQty(key: string, delta: number) {
    setCart((current) => current.map((line) => (line.key === key ? { ...line, qty: line.qty + delta } : line)).filter((line) => line.qty > 0));
  }

  function getItemCategory(item: OrderItem): string {
    return item.category ?? products.find((product) => product.id === item.product_id)?.category ?? '';
  }

  function saveTaxSettings(next: TaxItem[]) {
    const taxPercent = next.filter((tax) => tax.enabled).reduce((sum, tax) => sum + tax.percent, 0);
    const nextConfig = { ...config, taxes: next, tax_percent: taxPercent };
    setConfig(nextConfig);
    saveConfig(nextConfig);
  }

  function addTax(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = taxDraft.name.trim();
    if (!name || taxDraft.percent < 0) return;
    saveTaxSettings([...(config.taxes ?? []), { id: createId('tax'), name, percent: Number(taxDraft.percent), enabled: true }]);
    setTaxDraft({ name: '', percent: 0 });
  }

  const theme = config.theme ?? { background: '#f5f3ee', surface: '#fffefa', navigation: '#243c2e', text: '#28251f', accent: '#315d46' };
  const themeStyle = {
    '--app-bg': theme.background,
    '--paper': theme.surface,
    '--nav': theme.navigation,
    '--ink': theme.text,
    '--text-color': theme.text,
    '--green': theme.accent,
    '--green-dark': theme.accent,
  } as CSSProperties;

  function updateRoute(routeId: string, changes: Partial<PrinterRoute>) {
    saveRoutes(routes.map((route) => (route.id === routeId ? { ...route, ...changes } : route)));
  }

  function updateRouteSection(route: PrinterRoute, section: ReceiptSectionName, changes: Partial<ReceiptSectionSettings>) {
    const currentStyle = route.receipt_style;
    if (!currentStyle) return;
    updateRoute(route.id, { receipt_style: { ...currentStyle, [section]: { ...currentStyle[section], ...changes } } });
  }

  function sectionEditor(route: PrinterRoute, section: ReceiptSectionName, label: string) {
    const value = route.receipt_style?.[section];
    if (!value) return null;
    return (
      <div className="receipt-section-editor" key={section}>
        <label className="check-row">
          <input type="checkbox" checked={value.enabled} onChange={(event) => updateRouteSection(route, section, { enabled: event.target.checked })} />
          {label}
        </label>
        <select aria-label={`Rata ${label}`} value={value.align} onChange={(event) => updateRouteSection(route, section, { align: event.target.value as ReceiptAlignment })}>
          <option value="left">Rata kiri</option>
          <option value="center">Rata tengah</option>
          <option value="right">Rata kanan</option>
        </select>
        <select
          aria-label={`Ukuran ${label}`}
          value={value.size}
          onChange={(event) => updateRouteSection(route, section, { size: Number(event.target.value) as ReceiptSectionSettings['size'] })}
        >
          <option value={1}>Ukuran normal</option>
          <option value={2}>Ukuran besar</option>
          <option value={3}>Ukuran ekstra besar</option>
        </select>
        <label className="check-row">
          <input type="checkbox" checked={value.bold} onChange={(event) => updateRouteSection(route, section, { bold: event.target.checked })} />
          Bold
        </label>
      </div>
    );
  }

  async function storeImage(file: File, setter: (value: string) => void) {
    if (!file.type.startsWith('image/')) {
      setStatusMsg('Pilih file gambar.');
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(800 / Math.max(bitmap.width, bitmap.height), 1);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Gagal membaca gambar.');

      const preserveAlpha = file.type === 'image/png' || file.type === 'image/webp';
      if (!preserveAlpha) {
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
      } else {
        context.clearRect(0, 0, canvas.width, canvas.height);
      }

      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      setter(
        preserveAlpha
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL('image/jpeg', 0.78)
      );
      bitmap.close();
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : 'Gagal membaca gambar.');
    }
  }

  function clearLogo(key: 'app_logo' | 'navbar_logo' | 'receipt_logo', label: string) {
    setConfig((current) => {
      const next = { ...current, [key]: '' };
      saveConfig(next);
      return next;
    });
    setStatusMsg(`${label} dihapus.`);
  }

  function saveBackupFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        if (!window.confirm('Impor backup akan mengganti menu, kategori, gudang, order, pengguna, dan rute pada perangkat ini. Lanjutkan?')) return;
        const result = importBackupJson(String(reader.result ?? ''));
        setStatusMsg(`Backup dipulihkan: ${result.products} menu dan ${result.orders} order. Aplikasi dimuat ulang.`);
        window.location.reload();
      } catch (error) {
        setStatusMsg(`Backup gagal diimpor: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    reader.onerror = () => setStatusMsg('File backup tidak dapat dibaca.');
    reader.readAsText(file);
  }

  async function printOrder(
    order: Order,
    items: OrderItem[],
    isReprint = false,
    printMode: 'all' | 'receipt-only' = 'all',
    selectedRouteIds?: string[],
    itemMode: ItemSendMode = 'all'
  ) {
    const reports: string[] = [];
    let trackedItems = items;
    const destinations = routes.filter(
      (route) =>
        route.enabled !== false &&
        (!selectedRouteIds || selectedRouteIds.includes(route.id)) &&
        (route.prints_receipt || (printMode === 'all' && items.some((item) => route.category_ids.includes(getItemCategory(item)))))
    );
    const usedRoutes = destinations.length ? destinations : (routes.length || selectedRouteIds) ? [] : [initialRoute(config)];
    for (const route of usedRoutes) {
      const stationItems = route.prints_receipt
        ? trackedItems
        : printMode === 'all'
          ? trackedItems
              .filter((item) => route.category_ids.includes(getItemCategory(item)))
              .map((item) => {
                const pendingQty = Math.max(0, item.qty - (item.sent_qty_by_route?.[route.id] ?? 0));
                const qty = isReprint || itemMode === 'all' ? item.qty : pendingQty;
                return { ...item, qty, line_total: item.unit_price * qty };
              })
              .filter((item) => item.qty > 0)
          : [];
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
        config: routeConfig,
        order,
        items: stationItems,
        isReprint,
        ticketTitle: route.prints_receipt ? undefined : route.name,
        includeTotals: route.prints_receipt,
        style: route.receipt_style,
        logoRaster: await rasterizeReceiptLogo(config.receipt_logo ?? '', route.paper_width_mm),
      });
      const result = await printRawBytes(routeConfig, raw, route);
      reports.push(`${route.name}: ${result.message}`);
      if (result.ok && !isReprint && !route.prints_receipt && printMode === 'all') {
        trackedItems = trackedItems.map((item) =>
          route.category_ids.includes(getItemCategory(item))
            ? { ...item, sent_qty_by_route: { ...item.sent_qty_by_route, [route.id]: item.qty } }
            : item
        );
        updateOrderItems(order.id, trackedItems);
      }
    }
    return reports.length ? reports.join(' | ') : 'Tidak ada rute printer yang cocok dengan kategori item.';
  }

  function chooseOpenBillPrinters(order: Order) {
    const items = getOrderItemsByOrderId(order.id);
    const matchingRoutes = routes.filter(
      (route) => route.enabled !== false && (route.prints_receipt || items.some((item) => route.category_ids.includes(getItemCategory(item))))
    );
    if (!matchingRoutes.length) {
      setStatusMsg('Belum ada rute printer aktif yang cocok untuk bill ini. Periksa Admin > Rute bill.');
      return;
    }
    setOpenBillPrint({ orderId: order.id, routeIds: matchingRoutes.map((route) => route.id), itemMode: 'pending' });
  }

  async function printOpenBillNow() {
    if (!openBillPrint || !openBillPrint.routeIds.length || busy) return;
    const order = orders.find((candidate) => candidate.id === openBillPrint.orderId);
    if (!order) return;
    setBusy(true);
    try {
      const result = await printOrder(order, getOrderItemsByOrderId(order.id), false, 'all', openBillPrint.routeIds, openBillPrint.itemMode);
      setStatusMsg(`Open bill ${order.order_number} dicetak: ${result}`);
      setOpenBillPrint(null);
    } catch (error) {
      setStatusMsg(`Bill gagal dicetak: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  function checkout() {
    if (!cart.length || busy) return;
    if (paymentMethod === 'cash' && paidAmount < total) {
      setStatusMsg('Nominal tunai kurang dari total.');
      return;
    }
    if (!paymentPrintRoutes.length) {
      setStatusMsg('Tidak ada rute printer aktif. Periksa Admin > Rute bill.');
      return;
    }
    const primaryReceipt = paymentPrintRoutes.find((route) => route.prints_receipt) ?? paymentPrintRoutes[0];
    setPaymentPrint({ routeIds: [primaryReceipt.id], itemMode: 'pending' });
  }

  async function processCheckout(selectedRouteIds: string[], itemMode: ItemSendMode) {
    if (!cart.length || busy) return;
    if (paymentMethod === 'cash' && paidAmount < total) {
      setStatusMsg('Nominal tunai kurang dari total.');
      return;
    }
    setBusy(true);
    try {
      const orderId = activeBillId ?? crypto.randomUUID?.() ?? String(Date.now());
      const previousOrder = activeBillId ? orders.find((candidate) => candidate.id === activeBillId) : undefined;
      const order: Order = {
        id: orderId,
        order_number: previousOrder?.order_number ?? generateOrderNumber(orders.length),
        member_id: null,
        subtotal,
        discount: discountAmount,
        tax: taxTotal,
        total,
        payment_method: paymentMethod,
        paid_amount: paidAmount,
        change_amount: changeAmount,
        status: 'paid',
        created_at: previousOrder?.created_at ?? new Date().toISOString(),
        cashier_user_id: session?.id,
        cashier_username: session?.username,
        cashier_name: session?.display_name,
        paid_at: new Date().toISOString(),
        customer_name: customerName.trim(),
        waiter_name: waiterName.trim(),
        reservation_name: reservationName.trim(),
        taxes: activeTaxes,
        stock_deducted: true,
      };
      const items: OrderItem[] = cart.map((line, index) => ({
        id: `${orderId}-${index + 1}`,
        order_id: orderId,
        product_id: line.product.id,
        product_name: line.product.name,
        category: line.product.category,
        variant_note: line.variantNote,
        note: line.note,
        qty: line.qty,
        unit_price: line.product.base_price,
        line_total: line.product.base_price * line.qty,
        sent_qty_by_route: line.sent_qty_by_route,
      }));
      if (activeBillId) updateOrderTransaction(order, items);
      else saveOrderTransaction(order, items);

      const stockResult = adjustInventoryForOrderItems(items, 'deduct');
      setInventory(stockResult.updated);
      const lowMsg = stockResult.lowStock.length
        ? ` | Stok menipis: ${stockResult.lowStock.map((s) => `${s.name} (${s.stock} ${s.unit})`).join(', ')}`
        : '';

      setOrders(getOrders());
      const printReport = await printOrder(order, items, false, 'all', selectedRouteIds, itemMode);
      setOrders(getOrders());
      setCart([]);
      setActiveBillId(null);
      setCustomerName('');
      setWaiterName('');
      setReservationName('');
      setDiscountInput('0');
      setPaidInput('0');
      setStatusMsg(`Order ${order.order_number} tersimpan. ${printReport}${lowMsg}`);
    } catch (error) {
      setStatusMsg(`Order gagal diproses: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function saveOpenBill() {
    if (!cart.length || busy) return;
    setBusy(true);
    try {
      const orderId = activeBillId ?? crypto.randomUUID?.() ?? String(Date.now());
      const previous = activeBillId ? orders.find((order) => order.id === activeBillId) : undefined;
      const order: Order = {
        id: orderId,
        order_number: previous?.order_number ?? generateOrderNumber(orders.length),
        member_id: null,
        subtotal,
        discount: discountAmount,
        tax: taxTotal,
        total,
        payment_method: paymentMethod,
        paid_amount: 0,
        change_amount: 0,
        status: 'open',
        created_at: previous?.created_at ?? new Date().toISOString(),
        cashier_user_id: session?.id,
        cashier_username: session?.username,
        cashier_name: session?.display_name,
        customer_name: customerName.trim(),
        waiter_name: waiterName.trim(),
        reservation_name: reservationName.trim(),
        taxes: activeTaxes,
      };
      const items: OrderItem[] = cart.map((line, index) => ({
        id: `${orderId}-${index + 1}`,
        order_id: orderId,
        product_id: line.product.id,
        product_name: line.product.name,
        category: line.product.category,
        variant_note: line.variantNote,
        note: line.note,
        qty: line.qty,
        unit_price: line.product.base_price,
        line_total: line.product.base_price * line.qty,
        sent_qty_by_route: line.sent_qty_by_route,
      }));
      if (activeBillId) updateOrderTransaction(order, items);
      else saveOrderTransaction(order, items);
      setOrders(getOrders());
      setCart([]);
      setActiveBillId(null);
      setCustomerName('');
      setWaiterName('');
      setReservationName('');
      setDiscountInput('0');
      setStatusMsg(`Bill ${order.order_number} disimpan sebagai open bill. Gunakan Cetak bill di Riwayat untuk memilih printer.`);
    } finally {
      setBusy(false);
    }
  }

  function openBill(order: Order) {
    const oldItems = getOrderItemsByOrderId(order.id);
    setCart(
      oldItems.map((item) => {
        const savedProduct = products.find((candidate) => candidate.id === item.product_id);
        const product = savedProduct
          ? { ...savedProduct, name: item.product_name, base_price: item.unit_price, category: item.category ?? savedProduct.category }
          : { id: item.product_id, sku: '', name: item.product_name, category: item.category ?? '', base_price: item.unit_price, is_active: 1 };
        const key = `${item.id}-${Math.random().toString(36).slice(2, 5)}`;
        return { key, product, variantNote: item.variant_note, note: item.note ?? '', qty: item.qty, sent_qty_by_route: item.sent_qty_by_route };
      })
    );
    setCustomerName(order.customer_name ?? '');
    setWaiterName(order.waiter_name ?? '');
    setReservationName(order.reservation_name ?? '');
    setPaymentMethod(order.payment_method);
    setDiscountMode('amount');
    setDiscountInput(String(order.discount));
    setActiveBillId(order.id);
    setTab('pos');
    setStatusMsg(`Bill ${order.order_number} dibuka untuk diedit atau dibayar.`);
  }

  function reprint(order: Order) {
    const items = getOrderItemsByOrderId(order.id);
    const matchingRoutes = routes.filter(
      (route) => route.enabled !== false && (route.prints_receipt || items.some((item) => route.category_ids.includes(getItemCategory(item))))
    );
    if (!matchingRoutes.length) {
      setStatusMsg('Belum ada rute printer aktif yang cocok untuk cetak ulang order ini. Periksa Admin > Rute bill.');
      return;
    }
    const primaryReceipt = matchingRoutes.find((route) => route.prints_receipt) ?? matchingRoutes[0];
    setReprintPrint({ orderId: order.id, routeIds: [primaryReceipt.id], itemMode: 'all' });
  }

  async function printReprintNow() {
    if (!reprintPrint || !reprintPrint.routeIds.length || busy) return;
    const order = orders.find((candidate) => candidate.id === reprintPrint.orderId);
    if (!order) return;
    setBusy(true);
    try {
      const result = await printOrder(order, getOrderItemsByOrderId(order.id), true, 'all', reprintPrint.routeIds, reprintPrint.itemMode);
      setStatusMsg(`Reprint ${order.order_number}: ${result}`);
      setReprintPrint(null);
    } catch (error) {
      setStatusMsg(`Cetak ulang gagal: ${error instanceof Error ? error.message : String(error)}`);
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
    const cleanRecipe = productRecipe.filter((r) => r.item_id && r.qty_used > 0);
    const updated =
      editingProductId === null
        ? [
            ...products,
            {
              ...productDraft,
              id: Math.max(0, ...products.map((product) => product.id)) + 1,
              sku,
              name,
              is_active: 1,
              recipe: cleanRecipe,
              ...(productImage ? { image_data: productImage } : {}),
            },
          ]
        : products.map((product) =>
            product.id === editingProductId
              ? { ...product, ...productDraft, sku, name, recipe: cleanRecipe, image_data: productImage || product.image_data }
              : product
          );
    setProducts(updated);
    saveProducts(updated);
    setProductDraft({ ...emptyProduct, category: categories[0]?.id ?? '' });
    setProductImage('');
    setProductRecipe([]);
    setEditingProductId(null);
    setStatusMsg(editingProductId === null ? 'Menu ditambahkan.' : 'Menu diperbarui.');
  }

  function saveInventoryItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = inventoryDraft.name.trim();
    const unit = inventoryDraft.unit.trim() || 'pcs';
    if (!name) return;
    const next = editingInventoryId
      ? inventory.map((item) =>
          item.id === editingInventoryId
            ? {
                ...item,
                name,
                unit,
                stock: Number(inventoryDraft.stock) || 0,
                min_stock: Number(inventoryDraft.min_stock) || 0,
                updated_at: new Date().toISOString(),
              }
            : item
        )
      : [
          ...inventory,
          {
            id: createId('inv'),
            name,
            unit,
            stock: Number(inventoryDraft.stock) || 0,
            min_stock: Number(inventoryDraft.min_stock) || 0,
            updated_at: new Date().toISOString(),
          },
        ];
    setInventory(next);
    saveInventory(next);
    setInventoryDraft({ name: '', unit: 'pcs', stock: 0, min_stock: 5 });
    setEditingInventoryId(null);
    setStatusMsg(`${labels.storage_name}: bahan berhasil disimpan.`);
  }

  function adjustStockQuick(item: InventoryItem, delta: number) {
    const next = inventory.map((inv) =>
      inv.id === item.id ? { ...inv, stock: Math.round((inv.stock + delta) * 1000) / 1000, updated_at: new Date().toISOString() } : inv
    );
    setInventory(next);
    saveInventory(next);
  }

  function deleteInventoryItem(item: InventoryItem) {
    if (!window.confirm(`Hapus bahan ${item.name} dari ${labels.storage_name}?`)) return;
    const nextInv = inventory.filter((inv) => inv.id !== item.id);
    setInventory(nextInv);
    saveInventory(nextInv);
    const nextProducts = products.map((product) => ({
      ...product,
      recipe: (product.recipe ?? []).filter((r) => r.item_id !== item.id),
    }));
    setProducts(nextProducts);
    saveProducts(nextProducts);
    setProductRecipe((current) => current.filter((r) => r.item_id !== item.id));
    setStatusMsg(`Bahan ${item.name} dihapus.`);
  }

  function editProduct(product: Product) {
    setEditingProductId(product.id);
    setProductDraft({
      sku: product.sku,
      name: product.name,
      category: product.category,
      category_type_id: product.category_type_id ?? '',
      base_price: product.base_price,
    });
    setProductImage(product.image_data ?? '');
    setProductRecipe(product.recipe ?? []);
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
    const updated = [...categories, { id, name, types: [], ...(categoryImage ? { image_data: categoryImage } : {}) }];
    setCategories(updated);
    saveCategories(updated);
    setCategoryName('');
    setCategoryImage('');
    setProductDraft((draft) => (draft.category ? draft : { ...draft, category: id }));
    setStatusMsg('Kategori ditambahkan.');
  }

  function addCategoryType(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = categoryTypeDraft.name.trim();
    const category = categories.find((item) => item.id === categoryTypeDraft.categoryId);
    if (!category || !name) return;
    if ((category.types ?? []).some((type) => type.name.toLowerCase() === name.toLowerCase())) {
      setStatusMsg('Jenis itu sudah ada di kategori ini.');
      return;
    }
    const baseId = slugify(name);
    const id = (category.types ?? []).some((type) => type.id === baseId) ? `${baseId}_${Date.now().toString(36)}` : baseId;
    const next = categories.map((item) => (item.id === category.id ? { ...item, types: [...(item.types ?? []), { id, name }] } : item));
    setCategories(next);
    saveCategories(next);
    setCategoryTypeDraft({ ...categoryTypeDraft, name: '' });
  }

  function renameCategoryType(category: Category, type: CategoryType) {
    const name = window.prompt('Nama jenis baru:', type.name)?.trim();
    if (!name || name === type.name) return;
    if ((category.types ?? []).some((candidate) => candidate.id !== type.id && candidate.name.toLowerCase() === name.toLowerCase())) {
      setStatusMsg('Nama jenis sudah ada di kategori ini.');
      return;
    }
    const next = categories.map((item) =>
      item.id === category.id ? { ...item, types: (item.types ?? []).map((candidate) => (candidate.id === type.id ? { ...candidate, name } : candidate)) } : item
    );
    setCategories(next);
    saveCategories(next);
  }

  function deleteCategoryType(category: Category, type: CategoryType) {
    if (!window.confirm(`Hapus jenis ${type.name}? Menu di jenis ini tetap ada tanpa jenis.`)) return;
    const nextCategories = categories.map((item) =>
      item.id === category.id ? { ...item, types: (item.types ?? []).filter((candidate) => candidate.id !== type.id) } : item
    );
    const nextProducts = products.map((product) =>
      product.category === category.id && product.category_type_id === type.id ? { ...product, category_type_id: '' } : product
    );
    setCategories(nextCategories);
    saveCategories(nextCategories);
    setProducts(nextProducts);
    saveProducts(nextProducts);
    if (typeFilter === type.id) setTypeFilter('all');
  }

  function renameCategory(category: Category) {
    const name = window.prompt('Nama kategori baru:', category.name)?.trim();
    if (!name || name === category.name) return;
    if (categories.some((candidate) => candidate.id !== category.id && candidate.name.toLowerCase() === name.toLowerCase())) {
      setStatusMsg('Nama kategori sudah ada.');
      return;
    }
    const updated = categories.map((candidate) => (candidate.id === category.id ? { ...candidate, name } : candidate));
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
      ? users.map((user) =>
          user.id === editingUserId
            ? { ...user, username, display_name: displayName, role: userDraft.role, ...(userDraft.password ? { password: userDraft.password } : {}) }
            : user
        )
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
    saveRoutes([
      ...routes,
      {
        id: createId('route'),
        name: `Stasiun ${routes.length + 1}`,
        transport: 'bluetooth',
        address: '',
        port: 9100,
        paper_width_mm: config.paper_width_mm,
        cut_mode: config.cut_mode,
        feed_lines: 4,
        prints_receipt: false,
        category_ids: [],
        enabled: true,
        receipt_style: DEFAULT_ROUTE_RECEIPT_STYLE,
      },
    ]);
  }

  async function downloadBackup() {
    const fileName = `lagota-pos-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const bytes = new TextEncoder().encode(exportBackupJson());
    try {
      const res = await exportBytesToFile({
        fileName,
        mimeType: 'application/json',
        bytes,
      });
      setStatusMsg(`Backup tersimpan di ${res.locationLabel}.`);
    } catch (error) {
      setStatusMsg(`Gagal menyimpan backup: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function testRoute(route: PrinterRoute) {
    setBusy(true);
    try {
      const routeConfig: PosConfig = {
        ...config,
        printer_transport: route.transport,
        printer_ip: route.address,
        printer_port: route.port,
        paper_width_mm: route.paper_width_mm,
        cut_mode: route.cut_mode,
        feed_lines: route.feed_lines,
      };
      const result = await printRawBytes(routeConfig, buildEscPosTestCut(routeConfig), route);
      setStatusMsg(`${route.name}: ${result.message}`);
    } finally {
      setBusy(false);
    }
  }

  function renderPrinterRoute(route: PrinterRoute) {
    const style = route.receipt_style ?? DEFAULT_ROUTE_RECEIPT_STYLE;
    const onSection = (section: ReceiptSectionName, label: string) => sectionEditor(route, section, label);
    return (
      <article className={`route-card ${route.enabled === false ? 'route-disabled' : ''}`} key={route.id}>
        <div className="route-title">
          <label>
            Nama stasiun
            <input value={route.name} onChange={(event) => updateRoute(route.id, { name: event.target.value })} />
          </label>
          <div className="route-head-actions">
            <label className="check-row route-enabled">
              <input type="checkbox" checked={route.enabled !== false} onChange={(event) => updateRoute(route.id, { enabled: event.target.checked })} />
              Aktif
            </label>
            <button
              className="small-button danger"
              onClick={() => {
                if (routes.length === 1) {
                  setStatusMsg('Minimal perlu satu rute printer.');
                  return;
                }
                saveRoutes(routes.filter((candidate) => candidate.id !== route.id));
              }}
            >
              Hapus rute
            </button>
          </div>
        </div>
        <div className="form-grid route-fields">
          <label>
            Koneksi
            <select value={route.transport} onChange={(event) => updateRoute(route.id, { transport: event.target.value as PrinterRoute['transport'] })}>
              <option value="bluetooth">Bluetooth SPP bawaan HP</option>
              <option value="lan">LAN / Wi-Fi TCP</option>
            </select>
          </label>
          {route.transport === 'bluetooth' ? (
            <>
              <label>
                Printer Bluetooth terpasang
                <select value={route.address} onChange={(event) => updateRoute(route.id, { address: event.target.value })}>
                  <option value="">Pilih printer dari HP</option>
                  {pairedDevices.map((device) => (
                    <option key={device.address} value={device.address}>
                      {device.name} · {device.address}
                    </option>
                  ))}
                </select>
              </label>
              <div className="route-device-action">
                <button className="small-button" onClick={loadPairedDevices}>
                  Muat perangkat dari HP
                </button>
                {route.address && <small>Tersimpan: {route.address}</small>}
              </div>
            </>
          ) : (
            <>
              <label>
                IP printer
                <input value={route.address} placeholder="192.168.1.200" onChange={(event) => updateRoute(route.id, { address: event.target.value })} />
              </label>
              <label>
                Port TCP
                <input type="number" value={route.port} onChange={(event) => updateRoute(route.id, { port: Number(event.target.value) || 9100 })} />
              </label>
            </>
          )}
          <label>
            Lebar kertas
            <select value={route.paper_width_mm} onChange={(event) => updateRoute(route.id, { paper_width_mm: Number(event.target.value) as 58 | 80 })}>
              <option value={58}>58 mm</option>
              <option value={80}>80 mm</option>
            </select>
          </label>
          <label>
            Feed sebelum cut
            <input type="number" min="2" max="8" value={route.feed_lines} onChange={(event) => updateRoute(route.id, { feed_lines: Number(event.target.value) })} />
          </label>
        </div>
        <label className="check-row">
          <input type="checkbox" checked={route.prints_receipt} onChange={(event) => updateRoute(route.id, { prints_receipt: event.target.checked })} />
          Cetak bill penuh kasir
        </label>
        <div className="category-checks">
          <strong>Kirim kategori ke stasiun ini</strong>
          <div>
            {categories.map((category) => (
              <label className="check-row" key={category.id}>
                <input
                  type="checkbox"
                  checked={route.category_ids.includes(category.id)}
                  onChange={(event) =>
                    updateRoute(route.id, {
                      category_ids: event.target.checked
                        ? [...route.category_ids, category.id]
                        : route.category_ids.filter((id) => id !== category.id),
                    })
                  }
                />
                {category.name}
              </label>
            ))}
          </div>
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={style.show_item_price}
            onChange={(event) => updateRoute(route.id, { receipt_style: { ...style, show_item_price: event.target.checked } })}
          />
          Tampilkan harga per menu di bill
        </label>
        <details className="receipt-style-details">
          <summary>Atur isi, posisi, dan ukuran tiap bagian bill</summary>
          <div className="receipt-section-grid">
            {onSection('header', 'Header outlet/logo')}
            {onSection('order_info', 'Info order & pemesan')}
            {onSection('items', 'Daftar menu')}
            {onSection('totals', 'Subtotal, diskon & pajak')}
            {onSection('footer', 'Footer')}
          </div>
        </details>
        <button className="small-button" disabled={busy || !route.address.trim() || route.enabled === false} onClick={() => testRoute(route)}>
          Tes printer
        </button>
      </article>
    );
  }

  async function loadPairedDevices() {
    try {
      const devices = await listPairedBluetoothDevices();
      setPairedDevices(devices);
      setStatusMsg(
        devices.length
          ? `${devices.length} perangkat Bluetooth terpasang ditemukan.`
          : 'Belum ada perangkat Bluetooth terpasang. Pair printer lewat pengaturan Bluetooth HP.'
      );
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : String(error));
    }
  }

  if (!session) {
    return (
      <main className="login-screen" style={themeStyle}>
        <form className="login-card" onSubmit={login}>
          {config.app_logo ? <img className="login-logo" src={config.app_logo} alt="Logo outlet" /> : <div className="brand-mark">L</div>}
          <p className="eyebrow">LAGOTA CAFE & ROASTERY</p>
          <h1>Masuk ke POS</h1>
          <p className="muted">Login lokal tetap tersedia saat perangkat offline.</p>
          {statusMsg && <div className="notice">{statusMsg}</div>}
          <label>
            Username
            <input autoComplete="username" value={loginName} onChange={(event) => setLoginName(event.target.value)} required />
          </label>
          <label>
            Password
            <input type="password" autoComplete="current-password" value={loginPassword} onChange={(event) => setLoginPassword(event.target.value)} required />
          </label>
          <button className="primary wide" type="submit">
            Masuk
          </button>
          <small className="muted">Admin awal: admin / admin123. Ubah password melalui menu Admin → Pengguna.</small>
        </form>
      </main>
    );
  }

  return (
    <div className="app-shell" style={themeStyle}>
      <aside className="sidebar">
        <div className="brand">
          {config.navbar_logo ? (
            <img className="brand-logo" src={config.navbar_logo} alt="Logo navbar" />
          ) : (
            <span className="brand-mark small">{(config.navbar_name || 'L').slice(0, 1).toUpperCase()}</span>
          )}
          <div>
            <strong>{config.navbar_name || 'Lagota'}</strong>
            <small>{config.navbar_subtitle || 'Cafe POS'}</small>
          </div>
        </div>
        <div className="side-label">{labels.nav_workspace}</div>
        <nav className="side-nav">
          <button className={tab === 'pos' ? 'active' : ''} onClick={() => setTab('pos')}>
            <span>◫</span> {labels.nav_pos}
          </button>
          <button className={tab === 'orders' ? 'active' : ''} onClick={() => setTab('orders')}>
            <span>▤</span> {labels.nav_orders}
          </button>
          <button className={tab === 'report' ? 'active' : ''} onClick={() => setTab('report')}>
            <span>▥</span> {labels.nav_report}
          </button>
          <button className={tab === 'sync' ? 'active' : ''} onClick={() => setTab('sync')}>
            <span>⇄</span> Sync LAN
          </button>
          {session.role === 'admin' && (
            <button className={tab === 'admin' ? 'active' : ''} onClick={() => setTab('admin')}>
              <span>⚙</span> {labels.nav_admin}
            </button>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="user-chip">
            <div className="avatar">{session.display_name.slice(0, 1).toUpperCase()}</div>
            <div>
              <strong>{session.display_name}</strong>
              <small>{session.role === 'admin' ? 'Administrator' : 'Kasir'}</small>
            </div>
          </div>
          <button className="quiet wide" onClick={logout}>
            Keluar
          </button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div>
            <p className="eyebrow">{config.outlet_name}</p>
            <h1>
              {tab === 'pos'
                ? labels.pos_title
                : tab === 'orders'
                  ? labels.orders_title
                  : tab === 'report'
                    ? labels.report_title
                    : tab === 'sync'
                      ? 'Sync LAN'
                      : labels.admin_title}
            </h1>
          </div>
          <div className="sales-pill">
            <span>Penjualan tersimpan</span>
            <strong>{formatIdr(dailySales)}</strong>
          </div>
        </header>
        {statusMsg && (
          <div className="notice app-notice">
            <span>{statusMsg}</span>
            <button aria-label="Tutup" onClick={() => setStatusMsg('')}>
              ×
            </button>
          </div>
        )}

        {tab === 'sync' && (
          <section className="content-card">
            <div className="section-heading">
              <div>
                <p className="eyebrow">MULTI PERANGKAT</p>
                <h2>Sinkronisasi LAN</h2>
                <p className="muted">
                  {syncConfig.lastSyncedAt
                    ? `Terakhir sync: ${new Date(syncConfig.lastSyncedAt).toLocaleString('id-ID')}`
                    : 'Belum pernah sinkronisasi.'}
                </p>
              </div>
            </div>
            <div className="form-grid">
              <label>
                URL Server LAN
                <input
                  value={syncConfig.baseUrl}
                  placeholder="http://192.168.1.50:8787"
                  onChange={(event) => {
                    const next = { ...syncConfig, baseUrl: event.target.value };
                    setSyncConfig(next);
                    saveSyncConfig(next);
                  }}
                />
              </label>
              <label>
                PIN Sync
                <input
                  type="password"
                  value={syncConfig.pin}
                  placeholder="PIN"
                  onChange={(event) => {
                    const next = { ...syncConfig, pin: event.target.value };
                    setSyncConfig(next);
                    saveSyncConfig(next);
                  }}
                />
              </label>
            </div>
            <div className="form-actions">
              <button className="primary" disabled={busy || !syncConfig.baseUrl.trim()} onClick={() => void handleTwoWaySync()}>
                {busy ? 'Menyinkronkan...' : 'Sync dua arah'}
              </button>
              <button className="small-button" disabled={busy || !syncConfig.baseUrl.trim()} onClick={() => void handlePullSync()}>
                Tarik snapshot
              </button>
              <button className="small-button" disabled={busy || !syncConfig.baseUrl.trim()} onClick={() => void handlePushSync()}>
                Kirim snapshot
              </button>
            </div>
          </section>
        )}

        {tab === 'pos' && (
          <div className="pos-layout">
            <section className="catalog-panel">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">{labels.pos_menu_eyebrow}</p>
                  <h2>{labels.pos_menu_heading}</h2>
                </div>
                <span className="muted">{visibleProducts.length} menu tersedia</span>
              </div>
              <div className="category-picker">
                <button
                  className={`category-picker-card all-categories ${categoryFilter === 'all' ? 'selected' : ''}`}
                  onClick={() => {
                    setCategoryFilter('all');
                    setTypeFilter('all');
                  }}
                >
                  Semua
                </button>
                {categories.map((category) => (
                  <button
                    className={`category-picker-card ${categoryFilter === category.id ? 'selected' : ''}`}
                    key={category.id}
                    onClick={() => {
                      setCategoryFilter(category.id);
                      setTypeFilter('all');
                    }}
                  >
                    {category.name}
                  </button>
                ))}
              </div>
              {selectedCategory?.types?.length ? (
                <div className="filter-row type-filter-row">
                  <button className={typeFilter === 'all' ? 'filter active' : 'filter'} onClick={() => setTypeFilter('all')}>
                    Semua jenis
                  </button>
                  {selectedCategory.types.map((type) => (
                    <button className={typeFilter === type.id ? 'filter active' : 'filter'} key={type.id} onClick={() => setTypeFilter(type.id)}>
                      {type.name}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="product-grid">
                {visibleProducts.map((product) => (
                  <button
                    className={`product-card ${product.image_data ? 'has-photo' : ''}`}
                    style={
                      product.image_data
                        ? { backgroundImage: `linear-gradient(180deg, #1112 0%, #1119 45%, #111e 100%), url("${product.image_data}")` }
                        : undefined
                    }
                    key={product.id}
                    onClick={() => addToCart(product)}
                  >
                    {!product.image_data && <span className="product-icon">{product.name.slice(0, 1).toUpperCase()}</span>}
                    <span className="product-name">{product.name}</span>
                    <small>
                      {categories.find((category) => category.id === product.category)?.name ?? product.category}
                      {product.category_type_id
                        ? ` · ${categories.find((category) => category.id === product.category)?.types?.find((type) => type.id === product.category_type_id)?.name ?? ''}`
                        : ''}
                    </small>
                    <strong>{formatIdr(product.base_price)}</strong>
                    <span className="add-indicator">+</span>
                  </button>
                ))}
              </div>
              {!visibleProducts.length && <div className="empty-state">Belum ada menu aktif di kategori ini.</div>}
            </section>

            <aside className="cart-panel">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">{labels.pos_cart_eyebrow}</p>
                  <h2>{labels.pos_cart_heading}</h2>
                </div>
                <span className="count-badge">{cart.reduce((sum, item) => sum + item.qty, 0)}</span>
              </div>
              {activeBillId && (
                <div className="editing-bill">
                  Mengedit open bill {orders.find((order) => order.id === activeBillId)?.order_number}
                  <button
                    onClick={() => {
                      setActiveBillId(null);
                      setCart([]);
                    }}
                  >
                    Tutup bill
                  </button>
                </div>
              )}
              <form className="temporary-menu" onSubmit={addTemporaryMenu}>
                <p>{labels.pos_temp_heading}</p>
                <div className="temporary-menu-grid">
                  <input
                    value={customDraft.name}
                    onChange={(event) => setCustomDraft({ ...customDraft, name: event.target.value })}
                    placeholder="Contoh: Tambah telur"
                    aria-label="Nama menu sementara"
                    required
                  />
                  <input
                    type="number"
                    min="0"
                    value={customDraft.price}
                    onChange={(event) => setCustomDraft({ ...customDraft, price: Number(event.target.value) })}
                    placeholder="Harga"
                    aria-label="Harga menu sementara"
                    required
                  />
                  <select
                    value={customDraft.category}
                    onChange={(event) => setCustomDraft({ ...customDraft, category: event.target.value, category_type_id: '' })}
                    required
                  >
                    <option value="">Rute kategori</option>
                    {categories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                  {categories.find((category) => category.id === customDraft.category)?.types?.length ? (
                    <select
                      value={customDraft.category_type_id}
                      onChange={(event) => setCustomDraft({ ...customDraft, category_type_id: event.target.value })}
                    >
                      <option value="">Jenis (opsional)</option>
                      {categories
                        .find((category) => category.id === customDraft.category)
                        ?.types?.map((type) => (
                          <option key={type.id} value={type.id}>
                            {type.name}
                          </option>
                        ))}
                    </select>
                  ) : null}
                  <button className="small-button" type="submit">
                    Tambah ke bill
                  </button>
                </div>
                <input
                  className="item-note"
                  value={customDraft.note}
                  onChange={(event) => setCustomDraft({ ...customDraft, note: event.target.value })}
                  placeholder="Catatan tambahan (opsional)"
                />
              </form>
              <div className="cart-lines">
                {cart.length ? (
                  cart.map((line) => (
                    <div className="cart-line" key={line.key}>
                      <div className="cart-item-main">
                        <strong>{line.product.name}</strong>
                        <small>
                          {line.variantNote ? `${line.variantNote} · ` : ''}
                          {formatIdr(line.product.base_price)}
                        </small>
                        <input
                          className="item-note"
                          value={line.note}
                          placeholder="Catatan item (contoh: less sugar)"
                          onChange={(event) =>
                            setCart((current) => current.map((item) => (item.key === line.key ? { ...item, note: event.target.value } : item)))
                          }
                        />
                      </div>
                      <div className="qty-control">
                        <button aria-label="Batalkan satu item" onClick={() => updateQty(line.key, -1)}>
                          −
                        </button>
                        <span>{line.qty}</span>
                        <button onClick={() => updateQty(line.key, 1)}>+</button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="cart-empty">
                    <span>＋</span>
                    <strong>Keranjang masih kosong</strong>
                    <small>Pilih menu untuk mulai transaksi.</small>
                  </div>
                )}
              </div>
              <div className="discount-entry">
                <label>
                  Diskon
                  <select value={discountMode} onChange={(event) => setDiscountMode(event.target.value as typeof discountMode)}>
                    <option value="amount">Nominal (Rp)</option>
                    <option value="percent">Persen (%)</option>
                  </select>
                </label>
                <input type="number" min="0" value={discountInput} onChange={(event) => setDiscountInput(event.target.value)} aria-label="Nilai diskon" />
              </div>
              <div className="discount-entry">
                <label>
                  Tipe / paket PPN
                  <select
                    aria-label="Tipe atau paket PPN"
                    value={selectedTaxProfileId}
                    onChange={(event) => setSelectedTaxProfileId(event.target.value)}
                  >
                    <option value="">Tanpa pajak (0%)</option>
                    {taxProfiles.map((profile) => {
                      const totalPct = profile.items.reduce((sum, item) => sum + item.percent, 0);
                      return (
                        <option key={profile.id} value={profile.id}>
                          {profile.name} ({totalPct}%)
                        </option>
                      );
                    })}
                  </select>
                </label>
                <small className="muted">
                  {selectedTaxProfile
                    ? selectedTaxProfile.items.map((item) => `${item.name} ${item.percent}%`).join(' + ')
                    : 'Tidak ada pajak diterapkan'}
                </small>
              </div>
              <div className="totals">
                <div>
                  <span>Subtotal</span>
                  <strong>{formatIdr(subtotal)}</strong>
                </div>
                {discountAmount > 0 && (
                  <div>
                    <span>Diskon</span>
                    <strong>-{formatIdr(discountAmount)}</strong>
                  </div>
                )}
                {activeTaxes.map((tax) => (
                  <div key={tax.id}>
                    <span>
                      {tax.name} ({tax.percent}%)
                    </span>
                    <strong>{formatIdr(Math.round((taxableSubtotal * tax.percent) / 100))}</strong>
                  </div>
                ))}
                <div className="grand-total">
                  <span>Total</span>
                  <strong>{formatIdr(total)}</strong>
                </div>
              </div>
              <section className="checkout-details">
                <div className="checkout-details-heading">
                  <strong>Detail bill</strong>
                  <small>Pemesan dan pembayaran</small>
                </div>
                <div className="order-meta-fields">
                  <label className="field-label">
                    Nama pemesan
                    <input value={customerName} onChange={(event) => setCustomerName(event.target.value)} placeholder="Opsional" />
                  </label>
                  <label className="field-label">
                    Waiter
                    <input list="waiter-options" value={waiterName} onChange={(event) => setWaiterName(event.target.value)} placeholder="Nama waiter" />
                    <datalist id="waiter-options">
                      {users.map((user) => (
                        <option key={user.id} value={user.display_name} />
                      ))}
                    </datalist>
                  </label>
                  <label className="field-label">
                    Nama reservasi / meja
                    <input value={reservationName} onChange={(event) => setReservationName(event.target.value)} placeholder="Opsional" />
                  </label>
                </div>
                <div className="payment-fields">
                  <label className="field-label">
                    Metode pembayaran
                    <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}>
                      <option value="cash">Tunai</option>
                      <option value="qris">QRIS</option>
                      <option value="transfer">Transfer</option>
                    </select>
                  </label>
                  {paymentMethod === 'cash' && (
                    <div className="cash-field">
                      <label className="field-label">
                        Uang diterima
                        <input type="number" min="0" value={paidInput} onChange={(event) => setPaidInput(event.target.value)} />
                      </label>
                      <div className="change-line">
                        <span>Kembalian</span>
                        <strong>{formatIdr(changeAmount)}</strong>
                      </div>
                    </div>
                  )}
                </div>
              </section>
              <button className="primary checkout-button" disabled={!cart.length || busy} onClick={checkout}>
                {busy ? 'Memproses...' : activeBillId ? 'Selesaikan pembayaran' : labels.pos_pay_button}
                <span>→</span>
              </button>
              <button className="quiet wide open-bill-button" disabled={!cart.length || busy} onClick={saveOpenBill}>
                {activeBillId ? 'Simpan perubahan open bill' : labels.pos_open_bill_button}
              </button>
              <small className="print-hint">Open bill bisa dibuka lagi dari Riwayat. Stasiun terkait akan menerima tiket saat disimpan.</small>
            </aside>
          </div>
        )}

        {tab === 'orders' && (
          <div className="orders-page">
            <section className="content-card">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">{labels.orders_eyebrow}</p>
                  <h2>{labels.orders_heading}</h2>
                </div>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>No. order / nama</th>
                      <th>Waktu</th>
                      <th>Status</th>
                      <th>Metode</th>
                      <th>Total</th>
                      <th>Aksi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeOrders.map((order) => (
                      <tr key={order.id}>
                        <td>
                          <strong>{order.order_number}</strong>
                          {order.customer_name && (
                            <small className="table-sub">
                              {order.customer_name}
                              {order.reservation_name ? <> - {order.reservation_name}</> : ''}
                            </small>
                          )}
                        </td>
                        <td>{new Date(order.created_at).toLocaleString('id-ID')}</td>
                        <td>
                          <span className={`status-badge ${order.status}`}>
                            {order.status === 'open' ? 'Open bill' : order.status === 'void' ? 'Dibatalkan' : 'Lunas'}
                          </span>
                        </td>
                        <td>{order.payment_method.toUpperCase()}</td>
                        <td>{formatIdr(order.total)}</td>
                        <td>
                          <div className="row-actions">
                            {order.status === 'open' && (
                              <>
                                <button className="small-button" onClick={() => openBill(order)}>
                                  Buka / edit
                                </button>
                                <button className="small-button" onClick={() => chooseOpenBillPrinters(order)}>
                                  Cetak bill
                                </button>
                                <button
                                  className="small-button danger"
                                  onClick={() => {
                                    if (!window.confirm(`Pindahkan open bill ${order.order_number} ke daftar pemulihan? Bill dapat dipulihkan selama 7 hari.`))
                                      return;
                                    deleteOrder(order.id);
                                    setOrders(getOrders());
                                  }}
                                >
                                  Hapus
                                </button>
                              </>
                            )}
                            {order.status === 'paid' && (
                              <>
                                <button className="small-button" disabled={busy} onClick={() => reprint(order)}>
                                  Cetak ulang
                                </button>
                                <button
                                  className="small-button danger"
                                  onClick={() => {
                                    if (!window.confirm(`Batalkan order ${order.order_number}?`)) return;
                                    if (order.stock_deducted) {
                                      const restored = adjustInventoryForOrderItems(getOrderItemsByOrderId(order.id), 'restore');
                                      setInventory(restored.updated);
                                    }
                                    updateOrderStatus(order.id, 'void');
                                    setOrders(getOrders());
                                    setStatusMsg(`Order ${order.order_number} dibatalkan.`);
                                  }}
                                >
                                  Batalkan
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!activeOrders.length && <div className="empty-state">Belum ada order aktif.</div>}
            </section>
            <section className="content-card">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">{labels.orders_deleted_eyebrow}</p>
                  <h2>{labels.orders_deleted_heading}</h2>
                </div>
                <span className="muted">Disimpan selama 7 hari</span>
              </div>
              {deletedOpenBills.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>No. bill</th>
                        <th>Nama pemesan</th>
                        <th>Dihapus</th>
                        <th>Total</th>
                        <th>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deletedOpenBills.map((order) => (
                        <tr key={order.id}>
                          <td>
                            <strong>{order.order_number}</strong>
                          </td>
                          <td>{order.customer_name || '-'}</td>
                          <td>{order.deleted_at ? new Date(order.deleted_at).toLocaleString('id-ID') : '-'}</td>
                          <td>{formatIdr(order.total)}</td>
                          <td>
                            <button
                              className="small-button"
                              onClick={() => {
                                restoreOrder(order.id);
                                setOrders(getOrders());
                                setStatusMsg(`Open bill ${order.order_number} dipulihkan.`);
                              }}
                            >
                              Pulihkan bill
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty-state">Tidak ada open bill yang menunggu pemulihan.</div>
              )}
              <p className="muted admin-help">Bill yang sudah lewat 7 hari akan dihapus permanen otomatis beserta rincian itemnya.</p>
            </section>
          </div>
        )}

        {tab === 'report' && (
          <section className="content-card">
            <div className="section-heading">
              <div>
                <p className="eyebrow">{labels.report_eyebrow}</p>
                <h2>{labels.report_heading}</h2>
                <p className="muted">
                  User: {session.display_name} (@{session.username})
                </p>
              </div>
              <select aria-label="Periode rekap" value={reportPeriod} onChange={(event) => setReportPeriod(event.target.value as typeof reportPeriod)}>
                <option value="today">Hari ini</option>
                <option value="week">Minggu ini</option>
                <option value="month">Bulan ini</option>
                <option value="all">Semua waktu</option>
              </select>
            </div>
            <div className="sales-summary">
              <div>
                <small>Cash</small>
                <strong>{formatIdr(reportCashSales)}</strong>
              </div>
              <div>
                <small>Non-cash</small>
                <strong>{formatIdr(reportNonCashSales)}</strong>
              </div>
              <div>
                <small>Total penjualan</small>
                <strong>{formatIdr(reportOrders.reduce((sum, order) => sum + order.total, 0))}</strong>
              </div>
              <div>
                <small>Transaksi lunas</small>
                <strong>{reportOrders.length}</strong>
              </div>
            </div>
            <div className="report-downloads">
              <strong>Download laporan</strong>
              <button className="small-button" onClick={() => void downloadSalesReport('today')}>
                Harian (CSV)
              </button>
              <button className="small-button" onClick={() => void downloadSalesReport('week')}>
                Mingguan (CSV)
              </button>
              <button className="small-button" onClick={() => void downloadSalesReport('month')}>
                Bulanan (CSV)
              </button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Metode pembayaran</th>
                    <th>Jumlah transaksi</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {(['cash', 'qris', 'transfer'] as const).map((method) => {
                    const rows = reportOrders.filter((order) => order.payment_method === method);
                    return (
                      <tr key={method}>
                        <td>{method === 'cash' ? 'Tunai' : method.toUpperCase()}</td>
                        <td>{rows.length}</td>
                        <td>{formatIdr(rows.reduce((sum, order) => sum + order.total, 0))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!reportOrders.length && <div className="empty-state">Belum ada penjualan lunas untuk user ini pada periode terpilih.</div>}
          </section>
        )}

        {tab === 'admin' && session.role === 'admin' && (
          <div className="admin-layout">
            <nav className="admin-nav">
              {(
                [
                  ['products', 'Menu'],
                  ['categories', 'Kategori'],
                  ['storage', labels.storage_name],
                  ['printers', 'Rute bill'],
                  ['users', 'Pengguna'],
                  ['settings', 'Struk & POS'],
                  ['maintenance', 'Data & reset'],
                ] as [AdminSection, string][]
              ).map(([key, label]) => (
                <button className={adminSection === key ? 'active' : ''} key={key} onClick={() => setAdminSection(key)}>
                  {label}
                  <span>›</span>
                </button>
              ))}
            </nav>

            <section className="admin-content">
              {adminSection === 'products' && (
                <>
                  <div className="section-heading">
                    <div>
                      <p className="eyebrow">KATALOG</p>
                      <h2>Kelola menu</h2>
                    </div>
                  </div>
                  <form className="form-grid product-form" onSubmit={saveProduct}>
                    <label>
                      Nama menu
                      <input value={productDraft.name} onChange={(event) => setProductDraft({ ...productDraft, name: event.target.value })} required />
                    </label>
                    <label>
                      SKU
                      <input value={productDraft.sku} onChange={(event) => setProductDraft({ ...productDraft, sku: event.target.value })} required />
                    </label>
                    <label>
                      Kategori
                      <select
                        value={productDraft.category}
                        onChange={(event) => setProductDraft({ ...productDraft, category: event.target.value, category_type_id: '' })}
                        required
                      >
                        <option value="">Pilih kategori</option>
                        {categories.map((category) => (
                          <option key={category.id} value={category.id}>
                            {category.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Jenis dalam kategori
                      <select
                        value={productDraft.category_type_id ?? ''}
                        onChange={(event) => setProductDraft({ ...productDraft, category_type_id: event.target.value })}
                      >
                        <option value="">Tanpa jenis</option>
                        {categories
                          .find((item) => item.id === productDraft.category)
                          ?.types?.map((type) => (
                            <option key={type.id} value={type.id}>
                              {type.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Harga
                      <input
                        type="number"
                        min="0"
                        value={productDraft.base_price}
                        onChange={(event) => setProductDraft({ ...productDraft, base_price: Number(event.target.value) })}
                        required
                      />
                    </label>
                    <label>
                      Foto menu
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void storeImage(file, setProductImage);
                        }}
                      />
                    </label>
                    {productImage && <img className="image-preview" src={productImage} alt="Pratinjau menu" />}

                    <div className="recipe-box">
                      <div className="recipe-box-head">
                        <strong>Resep / Pemotongan {labels.storage_name}</strong>
                        <button
                          type="button"
                          className="small-button"
                          onClick={() => setProductRecipe((current) => [...current, { item_id: inventory[0]?.id ?? '', qty_used: 1 }])}
                          disabled={!inventory.length}
                        >
                          + Tambah bahan
                        </button>
                      </div>
                      {!inventory.length && (
                        <small className="muted">Tambahkan bahan baku dulu di menu {labels.storage_name} agar stok otomatis berkurang saat terjual.</small>
                      )}
                      {productRecipe.map((row, idx) => (
                        <div className="recipe-row" key={idx}>
                          <select
                            value={row.item_id}
                            onChange={(event) =>
                              setProductRecipe((current) => current.map((item, i) => (i === idx ? { ...item, item_id: event.target.value } : item)))
                            }
                          >
                            <option value="">Pilih bahan</option>
                            {inventory.map((inv) => (
                              <option key={inv.id} value={inv.id}>
                                {inv.name} ({inv.unit})
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={row.qty_used}
                            placeholder="Qty"
                            onChange={(event) =>
                              setProductRecipe((current) =>
                                current.map((item, i) => (i === idx ? { ...item, qty_used: Number(event.target.value) } : item))
                              )
                            }
                          />
                          <button
                            type="button"
                            className="small-button danger"
                            onClick={() => setProductRecipe((current) => current.filter((_, i) => i !== idx))}
                          >
                            Hapus
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="form-actions">
                      <button className="primary" type="submit">
                        {editingProductId ? 'Simpan perubahan' : 'Tambah menu'}
                      </button>
                      {editingProductId && (
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => {
                            setEditingProductId(null);
                            setProductDraft({ ...emptyProduct, category: categories[0]?.id ?? '' });
                            setProductImage('');
                            setProductRecipe([]);
                          }}
                        >
                          Batal
                        </button>
                      )}
                    </div>
                  </form>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Menu</th>
                          <th>Kategori</th>
                          <th>Harga</th>
                          <th>Aksi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {products.map((product) => (
                          <tr key={product.id}>
                            <td>
                              <strong>{product.name}</strong>
                              <small className="table-sub">
                                {product.sku}
                                {product.recipe?.length ? ` · ${product.recipe.length} bahan` : ''}
                              </small>
                            </td>
                            <td>{categories.find((category) => category.id === product.category)?.name ?? product.category}</td>
                            <td>{formatIdr(product.base_price)}</td>
                            <td>
                              <div className="row-actions">
                                <button className="small-button" onClick={() => editProduct(product)}>
                                  Ubah
                                </button>
                                <button className="small-button danger" onClick={() => deleteProduct(product)}>
                                  Hapus
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {adminSection === 'categories' && (
                <>
                  <div className="section-heading">
                    <div>
                      <p className="eyebrow">KATALOG</p>
                      <h2>Kategori menu</h2>
                    </div>
                  </div>
                  <form className="inline-form" onSubmit={addCategory}>
                    <label>
                      Nama kategori
                      <input value={categoryName} onChange={(event) => setCategoryName(event.target.value)} placeholder="Contoh: Pastry" required />
                    </label>
                    <label>
                      Foto kategori
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void storeImage(file, setCategoryImage);
                        }}
                      />
                    </label>
                    {categoryImage && <img className="image-preview" src={categoryImage} alt="Pratinjau kategori" />}
                    <button className="primary">Tambah kategori</button>
                  </form>
                  <form className="inline-form type-create-form" onSubmit={addCategoryType}>
                    <label>
                      Kategori untuk jenis
                      <select
                        value={categoryTypeDraft.categoryId}
                        onChange={(event) => setCategoryTypeDraft({ ...categoryTypeDraft, categoryId: event.target.value })}
                        required
                      >
                        <option value="">Pilih kategori</option>
                        {categories.map((category) => (
                          <option key={category.id} value={category.id}>
                            {category.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Nama jenis
                      <input
                        value={categoryTypeDraft.name}
                        onChange={(event) => setCategoryTypeDraft({ ...categoryTypeDraft, name: event.target.value })}
                        placeholder="Contoh: Nasi"
                        required
                      />
                    </label>
                    <button className="primary">Tambah jenis</button>
                  </form>
                  <div className="stack-list">
                    {categories.map((category) => (
                      <div className="stack-row" key={category.id}>
                        <div className="category-summary">
                          {category.image_data && <img src={category.image_data} alt="" />}
                          <div>
                            <strong>{category.name}</strong>
                            <small>{products.filter((product) => product.category === category.id).length} menu</small>
                            <div className="category-type-chips">
                              {(category.types ?? []).map((type) => (
                                <span className="type-chip" key={type.id}>
                                  {type.name}
                                  <button type="button" onClick={() => renameCategoryType(category, type)} aria-label={`Ubah ${type.name}`}>
                                    E
                                  </button>
                                  <button type="button" onClick={() => deleteCategoryType(category, type)} aria-label={`Hapus ${type.name}`}>
                                    x
                                  </button>
                                </span>
                              ))}
                            </div>
                            <label className="upload-inline">
                              Ubah foto
                              <input
                                type="file"
                                accept="image/*"
                                onChange={(event) => {
                                  const file = event.target.files?.[0];
                                  if (file)
                                    void storeImage(file, (image) => {
                                      const next = categories.map((item) => (item.id === category.id ? { ...item, image_data: image } : item));
                                      setCategories(next);
                                      saveCategories(next);
                                    });
                                }}
                              />
                            </label>
                          </div>
                        </div>
                        <div className="row-actions">
                          <button className="small-button" onClick={() => renameCategory(category)}>
                            Ubah nama
                          </button>
                          <button className="small-button danger" onClick={() => deleteCategory(category)}>
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {adminSection === 'storage' && (
                <>
                  <div className="section-heading">
                    <div>
                      <p className="eyebrow">BAHAN BAKU</p>
                      <h2>{labels.storage_name}</h2>
                    </div>
                  </div>
                  <p className="muted admin-help">
                    Stok akan otomatis berkurang saat transaksi dibayar sesuai resep di menu, dan kembali jika order lunas dibatalkan.
                  </p>
                  <form className="form-grid" onSubmit={saveInventoryItem}>
                    <label>
                      Nama bahan
                      <input
                        value={inventoryDraft.name}
                        onChange={(event) => setInventoryDraft({ ...inventoryDraft, name: event.target.value })}
                        placeholder="Contoh: Biji Kopi / Ayam / Telur"
                        required
                      />
                    </label>
                    <label>
                      Satuan
                      <input
                        value={inventoryDraft.unit}
                        onChange={(event) => setInventoryDraft({ ...inventoryDraft, unit: event.target.value })}
                        placeholder="pcs / gr / ml / porsi"
                        required
                      />
                    </label>
                    <label>
                      Stok sekarang
                      <input
                        type="number"
                        step="0.01"
                        value={inventoryDraft.stock}
                        onChange={(event) => setInventoryDraft({ ...inventoryDraft, stock: Number(event.target.value) })}
                        required
                      />
                    </label>
                    <label>
                      Batas stok menipis
                      <input
                        type="number"
                        step="0.01"
                        value={inventoryDraft.min_stock}
                        onChange={(event) => setInventoryDraft({ ...inventoryDraft, min_stock: Number(event.target.value) })}
                        required
                      />
                    </label>
                    <div className="form-actions">
                      <button className="primary" type="submit">
                        {editingInventoryId ? 'Simpan bahan' : 'Tambah bahan'}
                      </button>
                      {editingInventoryId && (
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => {
                            setEditingInventoryId(null);
                            setInventoryDraft({ name: '', unit: 'pcs', stock: 0, min_stock: 5 });
                          }}
                        >
                          Batal
                        </button>
                      )}
                    </div>
                  </form>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Bahan</th>
                          <th>Stok</th>
                          <th>Status</th>
                          <th>Aksi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {inventory.map((item) => {
                          const isLow = item.stock <= item.min_stock;
                          return (
                            <tr key={item.id}>
                              <td>
                                <strong>{item.name}</strong>
                                <small className="table-sub">
                                  Batas minimum: {item.min_stock} {item.unit}
                                </small>
                              </td>
                              <td>
                                <div className="stock-adjust">
                                  <button type="button" className="small-button" onClick={() => adjustStockQuick(item, -1)}>
                                    −1
                                  </button>
                                  <strong>
                                    {item.stock} {item.unit}
                                  </strong>
                                  <button type="button" className="small-button" onClick={() => adjustStockQuick(item, 1)}>
                                    +1
                                  </button>
                                </div>
                              </td>
                              <td>
                                <span className={`stock-badge ${isLow ? 'low' : ''}`}>{isLow ? 'Menipis' : 'Aman'}</span>
                              </td>
                              <td>
                                <div className="row-actions">
                                  <button
                                    className="small-button"
                                    onClick={() => {
                                      setEditingInventoryId(item.id);
                                      setInventoryDraft({ name: item.name, unit: item.unit, stock: item.stock, min_stock: item.min_stock });
                                    }}
                                  >
                                    Ubah
                                  </button>
                                  <button className="small-button danger" onClick={() => deleteInventoryItem(item)}>
                                    Hapus
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {!inventory.length && <div className="empty-state">Belum ada bahan baku di {labels.storage_name}.</div>}
                </>
              )}

              {adminSection === 'printers' && (
                <>
                  <div className="section-heading">
                    <div>
                      <p className="eyebrow">CETAK SEKALI KIRIM</p>
                      <h2>Rute bill & printer</h2>
                    </div>
                    <button className="primary" onClick={addRoute}>
                      + Tambah stasiun
                    </button>
                  </div>
                  <p className="muted admin-help">
                    Saat bayar, pilih printer tujuan; default hanya satu printer kasir. Item kategori hanya dikirim ke rute yang dipilih dan bisa dibatasi
                    ke item yang belum terkirim.
                  </p>
                  <div className="route-list">{routes.map(renderPrinterRoute)}</div>
                </>
              )}

              {adminSection === 'users' && (
                <>
                  <div className="section-heading">
                    <div>
                      <p className="eyebrow">AKSES LOKAL</p>
                      <h2>Akun pengguna</h2>
                    </div>
                  </div>
                  <p className="muted admin-help">Akun tersimpan di perangkat ini. Ubah password admin awal sebelum dipakai operasional.</p>
                  <form className="form-grid user-form" onSubmit={saveUser}>
                    <label>
                      Nama tampilan
                      <input value={userDraft.display_name} onChange={(event) => setUserDraft({ ...userDraft, display_name: event.target.value })} required />
                    </label>
                    <label>
                      Username
                      <input value={userDraft.username} onChange={(event) => setUserDraft({ ...userDraft, username: event.target.value })} required />
                    </label>
                    <label>
                      {editingUserId ? 'Password baru (kosongkan jika tetap)' : 'Password'}
                      <input
                        type="password"
                        value={userDraft.password}
                        onChange={(event) => setUserDraft({ ...userDraft, password: event.target.value })}
                        required={!editingUserId}
                      />
                    </label>
                    <label>
                      Peran
                      <select value={userDraft.role} onChange={(event) => setUserDraft({ ...userDraft, role: event.target.value as UserAccount['role'] })}>
                        <option value="cashier">Kasir</option>
                        <option value="admin">Admin</option>
                      </select>
                    </label>
                    <div className="form-actions">
                      <button className="primary">{editingUserId ? 'Simpan akun' : 'Tambah user'}</button>
                      {editingUserId && (
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => {
                            setEditingUserId(null);
                            setUserDraft({ username: '', display_name: '', password: '', role: 'cashier' });
                          }}
                        >
                          Batal
                        </button>
                      )}
                    </div>
                  </form>
                  <div className="stack-list">
                    {users.map((user) => (
                      <div className="stack-row" key={user.id}>
                        <div className="user-summary">
                          <div className="avatar">{user.display_name.slice(0, 1).toUpperCase()}</div>
                          <div>
                            <strong>
                              {user.display_name}
                              {user.id === session.id ? ' (Anda)' : ''}
                            </strong>
                            <small>
                              {user.username} · {user.role === 'admin' ? 'Admin' : 'Kasir'}
                            </small>
                          </div>
                        </div>
                        <div className="row-actions">
                          <button
                            className="small-button"
                            onClick={() => {
                              setEditingUserId(user.id);
                              setUserDraft({ username: user.username, display_name: user.display_name, password: '', role: user.role });
                            }}
                          >
                            Ubah login
                          </button>
                          <button className="small-button danger" onClick={() => removeUser(user)}>
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {adminSection === 'settings' && (
                <>
                  <div className="section-heading">
                    <div>
                      <p className="eyebrow">PENGATURAN</p>
                      <h2>Struk, pajak & tampilan</h2>
                    </div>
                  </div>
                  <div className="form-grid settings-form">
                    <label>
                      Nama outlet
                      <input value={config.outlet_name} onChange={(event) => setConfig({ ...config, outlet_name: event.target.value })} />
                    </label>
                    <label>
                      Alamat outlet
                      <input value={config.outlet_address} onChange={(event) => setConfig({ ...config, outlet_address: event.target.value })} />
                    </label>
                    <label>
                      Header struk
                      <input value={config.receipt_header} onChange={(event) => setConfig({ ...config, receipt_header: event.target.value })} />
                    </label>
                    <label>
                      Footer struk
                      <input value={config.receipt_footer} onChange={(event) => setConfig({ ...config, receipt_footer: event.target.value })} />
                    </label>
                    <label>
                      Lebar default
                      <select
                        value={config.paper_width_mm}
                        onChange={(event) => setConfig({ ...config, paper_width_mm: Number(event.target.value) as 58 | 80 })}
                      >
                        <option value={58}>58 mm</option>
                        <option value={80}>80 mm</option>
                      </select>
                    </label>
                    <label>
                      Auto-cut default
                      <select value={config.cut_mode} onChange={(event) => setConfig({ ...config, cut_mode: event.target.value as PosConfig['cut_mode'] })}>
                        <option value="partial">Partial cut (GS V 1)</option>
                        <option value="full">Full cut (GS V 0)</option>
                      </select>
                    </label>
                    <label>
                      Feed sebelum cut
                      <input
                        type="number"
                        min="2"
                        max="8"
                        value={config.feed_lines}
                        onChange={(event) => setConfig({ ...config, feed_lines: Number(event.target.value) })}
                      />
                    </label>
                    <label>
                      Logo aplikasi
                      <input
                        type="file"
                        accept="image/png,image/webp,image/jpeg"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void storeImage(file, (image) => setConfig((current) => ({ ...current, app_logo: image })));
                          event.currentTarget.value = '';
                        }}
                      />
                    </label>
                    {config.app_logo && (
                      <div className="logo-preview-row">
                        <img className="image-preview" src={config.app_logo} alt="Logo aplikasi" />
                        <button type="button" className="small-button danger" onClick={() => clearLogo('app_logo', 'Logo aplikasi')}>
                          Hapus logo aplikasi
                        </button>
                      </div>
                    )}
                    <label>
                      Nama di navbar
                      <input
                        value={config.navbar_name ?? 'Lagota'}
                        onChange={(event) => setConfig({ ...config, navbar_name: event.target.value })}
                        placeholder="Nama brand"
                      />
                    </label>
                    <label>
                      Subjudul navbar
                      <input
                        value={config.navbar_subtitle ?? 'Cafe POS'}
                        onChange={(event) => setConfig({ ...config, navbar_subtitle: event.target.value })}
                        placeholder="Contoh: Cafe POS"
                      />
                    </label>
                    <label>
                      Logo navbar
                      <input
                        type="file"
                        accept="image/png,image/webp,image/jpeg"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void storeImage(file, (image) => setConfig((current) => ({ ...current, navbar_logo: image })));
                          event.currentTarget.value = '';
                        }}
                      />
                    </label>
                    {config.navbar_logo && (
                      <div className="logo-preview-row">
                        <img className="image-preview" src={config.navbar_logo} alt="Logo navbar" />
                        <button type="button" className="small-button danger" onClick={() => clearLogo('navbar_logo', 'Logo navbar')}>
                          Hapus logo navbar
                        </button>
                      </div>
                    )}
                    <label>
                      Logo untuk bill/struk
                      <input
                        type="file"
                        accept="image/png,image/webp,image/jpeg"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void storeImage(file, (image) => setConfig((current) => ({ ...current, receipt_logo: image })));
                          event.currentTarget.value = '';
                        }}
                      />
                    </label>
                    {config.receipt_logo && (
                      <div className="logo-preview-row">
                        <img className="image-preview" src={config.receipt_logo} alt="Logo struk" />
                        <button type="button" className="small-button danger" onClick={() => clearLogo('receipt_logo', 'Logo struk')}>
                          Hapus logo struk
                        </button>
                      </div>
                    )}
                  </div>

                  <section className="settings-block">
                    <div className="section-heading">
                      <div>
                        <p className="eyebrow">MULTI PAJAK</p>
                        <h3>Atur pajak</h3>
                      </div>
                      <strong>Total aktif: {(config.taxes ?? []).filter((tax) => tax.enabled).reduce((sum, tax) => sum + tax.percent, 0)}%</strong>
                    </div>
                    <form className="inline-form" onSubmit={addTax}>
                      <label>
                        Nama pajak
                        <input value={taxDraft.name} onChange={(event) => setTaxDraft({ ...taxDraft, name: event.target.value })} placeholder="Contoh: PPN" required />
                      </label>
                      <label>
                        Persen
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={taxDraft.percent}
                          onChange={(event) => setTaxDraft({ ...taxDraft, percent: Number(event.target.value) })}
                          required
                        />
                      </label>
                      <button className="primary">Tambah pajak</button>
                    </form>
                    <div className="stack-list">
                      {(config.taxes ?? []).map((tax) => (
                        <div className="stack-row" key={tax.id}>
                          <label className="check-row">
                            <input
                              type="checkbox"
                              checked={tax.enabled}
                              onChange={(event) =>
                                saveTaxSettings((config.taxes ?? []).map((item) => (item.id === tax.id ? { ...item, enabled: event.target.checked } : item)))
                              }
                            />
                            <strong>{tax.name}</strong>
                          </label>
                          <div className="tax-edit">
                            <input
                              aria-label={tax.name}
                              type="number"
                              min="0"
                              step="0.01"
                              value={tax.percent}
                              onChange={(event) =>
                                saveTaxSettings((config.taxes ?? []).map((item) => (item.id === tax.id ? { ...item, percent: Number(event.target.value) } : item)))
                              }
                            />
                            <span>%</span>
                            <button className="small-button danger" onClick={() => saveTaxSettings((config.taxes ?? []).filter((item) => item.id !== tax.id))}>
                              Hapus
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="settings-block">
                    <div className="section-heading">
                      <div>
                        <p className="eyebrow">TEMA</p>
                        <h3>Warna aplikasi</h3>
                      </div>
                    </div>
                    <div className="color-settings">
                      <label>
                        Latar
                        <input type="color" value={theme.background} onChange={(event) => setConfig({ ...config, theme: { ...theme, background: event.target.value } })} />
                      </label>
                      <label>
                        Panel
                        <input type="color" value={theme.surface} onChange={(event) => setConfig({ ...config, theme: { ...theme, surface: event.target.value } })} />
                      </label>
                      <label>
                        Navigasi
                        <input type="color" value={theme.navigation} onChange={(event) => setConfig({ ...config, theme: { ...theme, navigation: event.target.value } })} />
                      </label>
                      <label>
                        Teks
                        <input type="color" value={theme.text} onChange={(event) => setConfig({ ...config, theme: { ...theme, text: event.target.value } })} />
                      </label>
                      <label>
                        Aksen/tombol
                        <input type="color" value={theme.accent} onChange={(event) => setConfig({ ...config, theme: { ...theme, accent: event.target.value } })} />
                      </label>
                    </div>
                  </section>

                  <section className="settings-block">
                    <div className="section-heading">
                      <div>
                        <p className="eyebrow">CUSTOM LABEL UI</p>
                        <h3>Ubah teks menu & halaman</h3>
                      </div>
                    </div>
                    <div className="labels-grid">
                      <label>Label section sidebar<input value={labels.nav_workspace} onChange={(e) => setLabel('nav_workspace', e.target.value)} /></label>
                      <label>Nama menu Gudang/Stok<input value={labels.storage_name} onChange={(e) => setLabel('storage_name', e.target.value)} /></label>
                      <label>Nav: Kasir<input value={labels.nav_pos} onChange={(e) => setLabel('nav_pos', e.target.value)} /></label>
                      <label>Nav: Riwayat order<input value={labels.nav_orders} onChange={(e) => setLabel('nav_orders', e.target.value)} /></label>
                      <label>Nav: Rekap penjualan<input value={labels.nav_report} onChange={(e) => setLabel('nav_report', e.target.value)} /></label>
                      <label>Nav: Admin<input value={labels.nav_admin} onChange={(e) => setLabel('nav_admin', e.target.value)} /></label>
                      <label>Judul halaman Kasir<input value={labels.pos_title} onChange={(e) => setLabel('pos_title', e.target.value)} /></label>
                      <label>Eyebrow Menu<input value={labels.pos_menu_eyebrow} onChange={(e) => setLabel('pos_menu_eyebrow', e.target.value)} /></label>
                      <label>Heading Pilih pesanan<input value={labels.pos_menu_heading} onChange={(e) => setLabel('pos_menu_heading', e.target.value)} /></label>
                      <label>Eyebrow Keranjang<input value={labels.pos_cart_eyebrow} onChange={(e) => setLabel('pos_cart_eyebrow', e.target.value)} /></label>
                      <label>Heading Keranjang<input value={labels.pos_cart_heading} onChange={(e) => setLabel('pos_cart_heading', e.target.value)} /></label>
                      <label>Heading Tambahan sementara<input value={labels.pos_temp_heading} onChange={(e) => setLabel('pos_temp_heading', e.target.value)} /></label>
                      <label>Tombol Bayar<input value={labels.pos_pay_button} onChange={(e) => setLabel('pos_pay_button', e.target.value)} /></label>
                      <label>Tombol Open Bill<input value={labels.pos_open_bill_button} onChange={(e) => setLabel('pos_open_bill_button', e.target.value)} /></label>
                      <label>Judul Riwayat Order<input value={labels.orders_title} onChange={(e) => setLabel('orders_title', e.target.value)} /></label>
                      <label>Judul Rekap Penjualan<input value={labels.report_title} onChange={(e) => setLabel('report_title', e.target.value)} /></label>
                      <label>Judul Panel Admin<input value={labels.admin_title} onChange={(e) => setLabel('admin_title', e.target.value)} /></label>
                    </div>
                  </section>

                  <form className="tax-profile-card" onSubmit={addTaxProfile}>
                    <div className="tax-profile-header">
                      <label style={{ flex: 1, minWidth: 220 }}>
                        Nama paket PPN
                        <input
                          value={taxProfileDraft.name}
                          onChange={(event) => setTaxProfileDraft((current) => ({ ...current, name: event.target.value }))}
                          placeholder="Contoh: PPN 1 / PPN 2"
                          required
                        />
                      </label>
                      <span className="tax-profile-total">
                        Total: {taxProfileDraft.items.reduce((sum, item) => sum + (Number(item.percent) || 0), 0)}%
                      </span>
                    </div>

                    <div className="tax-profile-items">
                      <div className="recipe-box-head">
                        <strong>Komponen pajak dalam paket</strong>
                        <button
                          type="button"
                          className="small-button"
                          onClick={() =>
                            setTaxProfileDraft((current) => ({
                              ...current,
                              items: [...current.items, { id: createId('tax-item'), name: '', percent: 0 }],
                            }))
                          }
                        >
                          + Tambah komponen
                        </button>
                      </div>

                      {taxProfileDraft.items.map((item, idx) => (
                        <div className="tax-profile-row" key={item.id}>
                          <input
                            value={item.name}
                            placeholder="Contoh: PPN / Service / Pajak"
                            onChange={(event) =>
                              setTaxProfileDraft((current) => ({
                                ...current,
                                items: current.items.map((row, i) => (i === idx ? { ...row, name: event.target.value } : row)),
                              }))
                            }
                            required
                          />
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={item.percent}
                            placeholder="%"
                            onChange={(event) =>
                              setTaxProfileDraft((current) => ({
                                ...current,
                                items: current.items.map((row, i) => (i === idx ? { ...row, percent: Number(event.target.value) } : row)),
                              }))
                            }
                            required
                          />
                          <button
                            type="button"
                            className="small-button danger"
                            disabled={taxProfileDraft.items.length === 1}
                            onClick={() =>
                              setTaxProfileDraft((current) => ({
                                ...current,
                                items: current.items.filter((_, i) => i !== idx),
                              }))
                            }
                          >
                            Hapus
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="form-actions">
                      <button className="primary" type="submit">
                        Simpan paket PPN
                      </button>
                    </div>
                  </form>

                  <div className="stack-list">
                    {taxProfiles.map((profile) => {
                      const isDefault = config.active_tax_profile_id === profile.id;
                      const totalPct = profile.items.reduce((sum, item) => sum + item.percent, 0);
                      return (
                        <div className="stack-row" key={profile.id}>
                          <div>
                            <div className="row-actions">
                              <strong>{profile.name}</strong>
                              <span className="tax-profile-total">{totalPct}%</span>
                              {isDefault && <span className="tax-profile-badge-active">Default aktif</span>}
                            </div>
                            <div className="tax-profile-chips">
                              {profile.items.map((item) => (
                                <span className="tax-profile-chip" key={item.id}>
                                  {item.name} · {item.percent}%
                                </span>
                              ))}
                            </div>
                          </div>
                          <div className="row-actions">
                            <button
                              type="button"
                              className="small-button"
                              onClick={() => {
                                setSelectedTaxProfileId(profile.id);
                                saveTaxProfiles(taxProfiles, profile.id);
                                setStatusMsg(`Default kasir diatur ke ${profile.name}.`);
                              }}
                            >
                              {isDefault ? 'Default aktif' : 'Jadikan default'}
                            </button>
                            <button
                              type="button"
                              className="small-button danger"
                              onClick={() => saveTaxProfiles(taxProfiles.filter((item) => item.id !== profile.id))}
                            >
                              Hapus
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="form-actions settings-actions">
                    <button
                      className="primary"
                      onClick={() => {
                        saveConfig(config);
                        setStatusMsg('Pengaturan tersimpan.');
                      }}
                    >
                      Simpan semua pengaturan
                    </button>
                    <button className="quiet" onClick={downloadBackup}>
                      Download backup data
                    </button>
                    <label className="quiet file-button">
                      Upload / pulihkan backup
                      <input
                        type="file"
                        accept=".json,application/json"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) saveBackupFile(file);
                          event.currentTarget.value = '';
                        }}
                      />
                    </label>
                  </div>
                </>
              )}

              {adminSection === 'maintenance' && (
                <>
                  <div className="section-heading">
                    <div>
                      <p className="eyebrow">PERAWATAN DATA</p>
                      <h2>Reset & hapus data</h2>
                    </div>
                  </div>
                  <p className="muted admin-help">
                    Reset penjualan menghapus seluruh order dan item order di perangkat ini. Reset pengaturan mengembalikan tampilan, pajak, printer, serta
                    rute ke bawaan; menu dan akun tetap tersimpan.
                  </p>
                  <div className="reset-actions">
                    <article className="settings-block">
                      <h3>Hapus data penjualan</h3>
                      <p className="muted">Riwayat order, open bill, dan rincian item akan dikosongkan. Katalog menu dan pengaturan tidak berubah.</p>
                      <button
                        className="small-button danger"
                        onClick={() => {
                          if (!window.confirm('Hapus seluruh data penjualan dan open bill di perangkat ini?')) return;
                          resetSalesData();
                          setOrders(getOrders());
                          setStatusMsg('Data penjualan dan open bill sudah dihapus.');
                        }}
                      >
                        Hapus semua penjualan
                      </button>
                    </article>
                    <article className="settings-block">
                      <h3>Reset pengaturan</h3>
                      <p className="muted">Mengembalikan konfigurasi POS dan rute printer ke bawaan. Data menu, kategori, akun, serta penjualan tetap tersimpan.</p>
                      <button
                        className="small-button danger"
                        onClick={() => {
                          if (!window.confirm('Reset seluruh pengaturan POS dan rute printer ke default?')) return;
                          resetSettingsToDefaults();
                          setConfig(getConfig());
                          setRoutes(getPrinterRoutes());
                          setStatusMsg('Pengaturan dan rute printer dikembalikan ke default.');
                        }}
                      >
                        Reset pengaturan ke default
                      </button>
                    </article>
                  </div>
                </>
              )}
            </section>
          </div>
        )}

        {pendingAdd && (
          <div
            className="modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setPendingAdd(null);
            }}
          >
            <section className="print-route-modal" role="dialog" aria-modal="true" aria-labelledby="pending-add-title">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">KONFIRMASI MENU</p>
                  <h2 id="pending-add-title">{pendingAdd.product.name}</h2>
                  <small className="muted">
                    {categories.find((category) => category.id === pendingAdd.product.category)?.name ?? pendingAdd.product.category}
                    {' · '}
                    {formatIdr(pendingAdd.product.base_price)}
                  </small>
                </div>
                <button className="quiet" type="button" onClick={() => setPendingAdd(null)}>
                  Tutup
                </button>
              </div>
              <div className="form-grid">
                <label>
                  Jumlah (qty)
                  <input
                    type="number"
                    min="1"
                    value={pendingAdd.qty}
                    onChange={(event) =>
                      setPendingAdd((current) =>
                        current ? { ...current, qty: Math.max(1, Number(event.target.value) || 1) } : null
                      )
                    }
                  />
                </label>
                <label>
                  Catatan item (opsional)
                  <input
                    value={pendingAdd.note}
                    placeholder="Contoh: less sugar, no ice"
                    onChange={(event) =>
                      setPendingAdd((current) => (current ? { ...current, note: event.target.value } : null))
                    }
                  />
                </label>
              </div>
              <div className="totals">
                <div className="grand-total">
                  <span>Subtotal item</span>
                  <strong>{formatIdr(pendingAdd.product.base_price * Math.max(1, pendingAdd.qty || 1))}</strong>
                </div>
              </div>
              <div className="form-actions">
                <button className="quiet" type="button" onClick={() => setPendingAdd(null)}>
                  Batal
                </button>
                <button className="primary" type="button" onClick={confirmAddToCart}>
                  Masukkan ke bill
                </button>
              </div>
            </section>
          </div>
        )}

        {paymentPrint && (
          <div
            className="modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setPaymentPrint(null);
            }}
          >
            <section className="print-route-modal" role="dialog" aria-modal="true" aria-labelledby="payment-print-title">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">PEMBAYARAN</p>
                  <h2 id="payment-print-title">Pilih printer bill</h2>
                  <small className="muted">Default hanya printer kasir. Status transaksi tetap dibayar walau printer gagal.</small>
                </div>
                <button className="quiet" onClick={() => setPaymentPrint(null)}>
                  Tutup
                </button>
              </div>
              <label className="check-row print-select-all">
                <input
                  type="checkbox"
                  checked={paymentPrintRoutes.length > 0 && paymentPrint.routeIds.length === paymentPrintRoutes.length}
                  onChange={(event) =>
                    setPaymentPrint({ ...paymentPrint, routeIds: event.target.checked ? paymentPrintRoutes.map((route) => route.id) : [] })
                  }
                />
                Pilih semua printer yang cocok
              </label>
              <div className="print-route-options">
                {paymentPrintRoutes.map((route) => (
                  <label className="print-route-option" key={route.id}>
                    <input
                      type="checkbox"
                      checked={paymentPrint.routeIds.includes(route.id)}
                      onChange={(event) =>
                        setPaymentPrint({
                          ...paymentPrint,
                          routeIds: event.target.checked
                            ? [...paymentPrint.routeIds, route.id]
                            : paymentPrint.routeIds.filter((id) => id !== route.id),
                        })
                      }
                    />
                    <span>
                      <strong>{route.name}</strong>
                      <small>
                        {route.prints_receipt
                          ? 'Bill kasir penuh'
                          : categories
                              .filter((category) => route.category_ids.includes(category.id))
                              .map((category) => category.name)
                              .join(', ') || 'Tiket kategori'}{' '}
                        | {route.paper_width_mm} mm | {route.transport.toUpperCase()}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              <div className="send-mode-choice">
                <strong>Untuk printer kategori</strong>
                <label>
                  <input
                    type="radio"
                    name="payment-item-send-mode"
                    checked={paymentPrint.itemMode === 'pending'}
                    onChange={() => setPaymentPrint({ ...paymentPrint, itemMode: 'pending' })}
                  />
                  Kirim tambahan yang belum terkirim
                </label>
                <label>
                  <input
                    type="radio"
                    name="payment-item-send-mode"
                    checked={paymentPrint.itemMode === 'all'}
                    onChange={() => setPaymentPrint({ ...paymentPrint, itemMode: 'all' })}
                  />
                  Kirim seluruh item
                </label>
              </div>
              <div className="form-actions">
                <button className="quiet" onClick={() => setPaymentPrint(null)}>
                  Batal
                </button>
                <button
                  className="primary"
                  disabled={!paymentPrint.routeIds.length || busy}
                  onClick={() => {
                    const selection = paymentPrint;
                    setPaymentPrint(null);
                    void processCheckout(selection.routeIds, selection.itemMode);
                  }}
                >
                  Proses bayar & cetak
                </button>
              </div>
            </section>
          </div>
        )}

        {reprintPrint && reprintOrder && (
          <div
            className="modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setReprintPrint(null);
            }}
          >
            <section className="print-route-modal" role="dialog" aria-modal="true" aria-labelledby="reprint-print-title">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">CETAK ULANG</p>
                  <h2 id="reprint-print-title">Pilih printer tujuan</h2>
                  <small className="muted">{reprintOrder.order_number} - Default hanya printer utama</small>
                </div>
                <button className="quiet" onClick={() => setReprintPrint(null)}>
                  Tutup
                </button>
              </div>
              <label className="check-row print-select-all">
                <input
                  type="checkbox"
                  checked={reprintRoutes.length > 0 && reprintPrint.routeIds.length === reprintRoutes.length}
                  onChange={(event) =>
                    setReprintPrint({ ...reprintPrint, routeIds: event.target.checked ? reprintRoutes.map((route) => route.id) : [] })
                  }
                />
                Pilih semua printer yang cocok
              </label>
              <div className="send-mode-choice">
                <strong>Untuk printer kategori</strong>
                <label>
                  <input
                    type="radio"
                    name="reprint-item-send-mode"
                    checked={reprintPrint.itemMode === 'all'}
                    onChange={() => setReprintPrint({ ...reprintPrint, itemMode: 'all' })}
                  />
                  Kirim seluruh item
                </label>
                <label>
                  <input
                    type="radio"
                    name="reprint-item-send-mode"
                    checked={reprintPrint.itemMode === 'pending'}
                    onChange={() => setReprintPrint({ ...reprintPrint, itemMode: 'pending' })}
                  />
                  Kirim tambahan yang belum terkirim
                </label>
              </div>
              <div className="print-route-options">
                {reprintRoutes.map((route) => (
                  <label className="print-route-option" key={route.id}>
                    <input
                      type="checkbox"
                      checked={reprintPrint.routeIds.includes(route.id)}
                      onChange={(event) =>
                        setReprintPrint({
                          ...reprintPrint,
                          routeIds: event.target.checked
                            ? [...reprintPrint.routeIds, route.id]
                            : reprintPrint.routeIds.filter((id) => id !== route.id),
                        })
                      }
                    />
                    <span>
                      <strong>{route.name}</strong>
                      <small>
                        {route.prints_receipt
                          ? 'Bill kasir penuh'
                          : categories
                              .filter((category) => route.category_ids.includes(category.id))
                              .map((category) => category.name)
                              .join(', ') || 'Tiket kategori'}{' '}
                        | {route.paper_width_mm} mm | {route.transport.toUpperCase()}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              {!reprintRoutes.length && <p className="empty-state">Tidak ada rute aktif yang cocok untuk item order ini.</p>}
              <div className="form-actions">
                <button className="quiet" onClick={() => setReprintPrint(null)}>
                  Batal
                </button>
                <button className="primary" disabled={busy || !reprintPrint.routeIds.length} onClick={() => void printReprintNow()}>
                  {busy ? 'Mengirim ke printer...' : 'Cetak ulang ke printer terpilih'}
                </button>
              </div>
            </section>
          </div>
        )}

        {openBillPrint && openPrintOrder && (
          <div
            className="modal-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setOpenBillPrint(null);
            }}
          >
            <section className="print-route-modal" role="dialog" aria-modal="true" aria-labelledby="open-bill-print-title">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">OPEN BILL</p>
                  <h2 id="open-bill-print-title">Pilih printer tujuan</h2>
                  <small className="muted">{openPrintOrder.order_number} - Status tetap open bill</small>
                </div>
                <button className="quiet" onClick={() => setOpenBillPrint(null)}>
                  Tutup
                </button>
              </div>
              <label className="check-row print-select-all">
                <input
                  type="checkbox"
                  checked={openPrintRoutes.length > 0 && openBillPrint.routeIds.length === openPrintRoutes.length}
                  onChange={(event) =>
                    setOpenBillPrint({ ...openBillPrint, routeIds: event.target.checked ? openPrintRoutes.map((route) => route.id) : [] })
                  }
                />
                Pilih semua printer yang cocok
              </label>
              <div className="send-mode-choice">
                <strong>Untuk printer kategori</strong>
                <label>
                  <input
                    type="radio"
                    name="open-item-send-mode"
                    checked={openBillPrint.itemMode === 'pending'}
                    onChange={() => setOpenBillPrint({ ...openBillPrint, itemMode: 'pending' })}
                  />
                  Kirim tambahan yang belum terkirim
                </label>
                <label>
                  <input
                    type="radio"
                    name="open-item-send-mode"
                    checked={openBillPrint.itemMode === 'all'}
                    onChange={() => setOpenBillPrint({ ...openBillPrint, itemMode: 'all' })}
                  />
                  Kirim seluruh item
                </label>
              </div>
              <div className="print-route-options">
                {openPrintRoutes.map((route) => (
                  <label className="print-route-option" key={route.id}>
                    <input
                      type="checkbox"
                      checked={openBillPrint.routeIds.includes(route.id)}
                      onChange={(event) =>
                        setOpenBillPrint({
                          ...openBillPrint,
                          routeIds: event.target.checked
                            ? [...openBillPrint.routeIds, route.id]
                            : openBillPrint.routeIds.filter((id) => id !== route.id),
                        })
                      }
                    />
                    <span>
                      <strong>{route.name}</strong>
                      <small>
                        {route.prints_receipt
                          ? 'Bill kasir penuh'
                          : categories
                              .filter((category) => route.category_ids.includes(category.id))
                              .map((category) => category.name)
                              .join(', ') || 'Tiket kategori'}{' '}
                        | {route.paper_width_mm} mm | {route.transport.toUpperCase()}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              {!openPrintRoutes.length && <p className="empty-state">Tidak ada rute aktif yang cocok untuk item bill ini.</p>}
              <div className="form-actions">
                <button className="quiet" onClick={() => setOpenBillPrint(null)}>
                  Batal
                </button>
                <button className="primary" disabled={busy || !openBillPrint.routeIds.length} onClick={() => void printOpenBillNow()}>
                  {busy ? 'Mengirim ke printer...' : 'Cetak ke printer terpilih'}
                </button>
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;