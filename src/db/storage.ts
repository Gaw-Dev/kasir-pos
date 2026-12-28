import type { Category, InventoryItem, LanSyncSnapshot, Member, Order, OrderItem, PosConfig, PrinterRoute, Product, RouteReceiptSettings, UiLabels, UserAccount } from './schema';
import { DEFAULT_CONFIG, SEED_PRODUCTS } from './seed';
import { Capacitor, registerPlugin } from '@capacitor/core';

interface FileExportPluginBridge {
  saveToDownloads(options: {
    fileName: string;
    mimeType: string;
    base64Data: string;
  }): Promise<{ ok: boolean; path?: string; uri?: string }>;
  shareUri(options: {
    uri: string;
    mimeType?: string;
    title?: string;
  }): Promise<{ ok: boolean }>;
}

const FileExport = registerPlugin<FileExportPluginBridge>('FileExport');

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export async function exportBytesToFile(params: {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  openShareSheet?: boolean;
}): Promise<{ ok: boolean; locationLabel: string; uri?: string }> {
  const { fileName, mimeType, bytes, openShareSheet = false } = params;

  if (Capacitor.isNativePlatform()) {
    const base64Data = bytesToBase64(bytes);
    const res = await FileExport.saveToDownloads({ fileName, mimeType, base64Data });
    if (openShareSheet && res.uri) {
      await FileExport.shareUri({ uri: res.uri, mimeType, title: fileName });
    }
    return {
      ok: Boolean(res.ok),
      locationLabel: res.path ?? `Download/LagotaPOS/${fileName}`,
      uri: res.uri,
    };
  }

  const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
  return { ok: true, locationLabel: fileName };
}

const KEYS = {
  config: 'lagota_pos_config_v1',
  products: 'lagota_pos_products_v1',
  members: 'lagota_pos_members_v1',
  orders: 'lagota_pos_orders_v1',
  orderItems: 'lagota_pos_order_items_v1',
  deviceId: 'lagota_pos_device_id_v1',
  categories: 'lagota_pos_categories_v1',
  users: 'lagota_pos_users_v1',
  routes: 'lagota_pos_printer_routes_v1',
  session: 'lagota_pos_session_v1',
  inventory: 'lagota_pos_inventory_v1',
  syncConfig: 'lagota_pos_sync_config_v1',
};

export interface LanSyncConfig {
  baseUrl: string;
  pin: string;
  lastSyncedAt?: string;
}

export function getSyncConfig(): LanSyncConfig {
  const raw = localStorage.getItem(KEYS.syncConfig);
  if (!raw) return { baseUrl: '', pin: '' };
  try {
    const parsed = JSON.parse(raw) as Partial<LanSyncConfig>;
    return {
      baseUrl: parsed.baseUrl ?? '',
      pin: parsed.pin ?? '',
      lastSyncedAt: parsed.lastSyncedAt,
    };
  } catch {
    return { baseUrl: '', pin: '' };
  }
}

export function saveSyncConfig(cfg: LanSyncConfig): void {
  localStorage.setItem(KEYS.syncConfig, JSON.stringify(cfg));
}

export const DEFAULT_UI_LABELS: UiLabels = {
  nav_workspace: 'WORKSPACE',
  nav_pos: 'Kasir',
  nav_orders: 'Riwayat order',
  nav_report: 'Rekap penjualan',
  nav_admin: 'Admin',
  pos_title: 'Kasir',
  pos_menu_eyebrow: 'MENU',
  pos_menu_heading: 'Pilih pesanan',
  pos_cart_eyebrow: 'TRANSAKSI BARU',
  pos_cart_heading: 'Keranjang',
  pos_temp_heading: 'Tambahan sementara',
  pos_pay_button: 'Bayar & cetak bill',
  pos_open_bill_button: 'Simpan sebagai open bill',
  orders_title: 'Riwayat order',
  orders_eyebrow: 'TRANSAKSI LOKAL',
  orders_heading: 'Order & open bill',
  orders_deleted_eyebrow: 'PEMULIHAN SEMENTARA',
  orders_deleted_heading: 'Open bill terhapus',
  report_title: 'Rekap penjualan',
  report_eyebrow: 'LAPORAN PENJUALAN',
  report_heading: 'Rekap penjualan',
  admin_title: 'Panel admin',
  storage_name: 'Gudang / Stok',
};

const DEFAULT_CATEGORIES: Category[] = [
  { id: 'makanan', name: 'Makanan', types: [{ id: 'nasi', name: 'Nasi' }, { id: 'lauk', name: 'Lauk' }, { id: 'mie', name: 'Mie' }] },
  { id: 'minuman', name: 'Minuman', types: [{ id: 'kopi', name: 'Kopi' }, { id: 'milk', name: 'Milk' }, { id: 'non_kopi', name: 'Non Kopi' }] },
  { id: 'cemilan', name: 'Cemilan', types: [{ id: 'gorengan', name: 'Gorengan' }, { id: 'bakar', name: 'Bakar' }] },
];
const LEGACY_SEED_NAMES = ['Espresso / Americano Hot', 'Iced Americano', 'Filter Black Coffee', 'Caramel / Vanilla Coffee', 'Cafe Latte / Milk Drink', 'Special Tea', 'Bottled Coffee 250ml', 'Bottled Coffee 1 Liter'];

const DEFAULT_SECTION = { align: 'left' as const, size: 1 as const, bold: false, enabled: true };
export const DEFAULT_ROUTE_RECEIPT_STYLE: RouteReceiptSettings = {
  header: { ...DEFAULT_SECTION, align: 'center', bold: true },
  order_info: { ...DEFAULT_SECTION },
  items: { ...DEFAULT_SECTION },
  totals: { ...DEFAULT_SECTION },
  footer: { ...DEFAULT_SECTION, align: 'center' },
  show_item_price: true,
};

export function getDeviceId(): string {
  let id = localStorage.getItem(KEYS.deviceId);
  if (!id) {
    id = 'D' + Math.random().toString(36).slice(2, 6).toUpperCase();
    localStorage.setItem(KEYS.deviceId, id);
  }
  return id;
}

export function initLocalDatabase(): void {
  if (!localStorage.getItem(KEYS.config)) {
    localStorage.setItem(KEYS.config, JSON.stringify({ ...DEFAULT_CONFIG, ui_labels: DEFAULT_UI_LABELS }));
  }
  if (!localStorage.getItem(KEYS.products)) {
    const seeded: Product[] = SEED_PRODUCTS.map((p, idx) => ({ ...p, id: idx + 1 }));
    localStorage.setItem(KEYS.products, JSON.stringify(seeded));
  }
  if (!localStorage.getItem(KEYS.members)) {
    localStorage.setItem(KEYS.members, JSON.stringify([] as Member[]));
  }
  if (!localStorage.getItem(KEYS.orders)) {
    localStorage.setItem(KEYS.orders, JSON.stringify([] as Order[]));
  }
  if (!localStorage.getItem(KEYS.orderItems)) {
    localStorage.setItem(KEYS.orderItems, JSON.stringify([] as OrderItem[]));
  }
  if (!localStorage.getItem(KEYS.categories)) {
    localStorage.setItem(KEYS.categories, JSON.stringify(DEFAULT_CATEGORIES));
  }
  if (!localStorage.getItem(KEYS.inventory)) {
    localStorage.setItem(KEYS.inventory, JSON.stringify([] as InventoryItem[]));
  }
  if (!localStorage.getItem(KEYS.users)) {
    const initialAdmin: UserAccount[] = [{
      id: 'user-admin', username: 'admin', display_name: 'Administrator', password: 'admin123', role: 'admin',
    }];
    localStorage.setItem(KEYS.users, JSON.stringify(initialAdmin));
  }
  if (!localStorage.getItem(KEYS.routes)) {
    const config = JSON.parse(localStorage.getItem(KEYS.config)!) as PosConfig;
    const defaultRoute: PrinterRoute[] = [{
      id: 'route-kasir', name: 'Kasir', transport: config.printer_transport === 'bluetooth' ? 'bluetooth' : 'lan',
      address: config.printer_ip, port: config.printer_port, paper_width_mm: config.paper_width_mm,
      cut_mode: config.cut_mode, feed_lines: config.feed_lines, prints_receipt: true, category_ids: [],
    }];
    localStorage.setItem(KEYS.routes, JSON.stringify(defaultRoute));
  }
  const products = JSON.parse(localStorage.getItem(KEYS.products)!) as Product[];
  const categories = JSON.parse(localStorage.getItem(KEYS.categories)!) as Category[];
  const orders = JSON.parse(localStorage.getItem(KEYS.orders)!) as Order[];
  const isUntouchedLegacySeed = products.length === LEGACY_SEED_NAMES.length
    && products.every((product, index) => product.name === LEGACY_SEED_NAMES[index])
    && categories.length === 8
    && categories.every((category) => ['hot_coffee', 'iced_coffee', 'black_coffee', 'flavored_coffee', 'milk_drinks', 'special_teas', 'bottled_250ml', 'bottled_1l'].includes(category.id));
  if (isUntouchedLegacySeed && orders.length === 0) {
    const seeded: Product[] = SEED_PRODUCTS.map((product, index) => ({ ...product, id: index + 1 }));
    localStorage.setItem(KEYS.products, JSON.stringify(seeded));
    localStorage.setItem(KEYS.categories, JSON.stringify(DEFAULT_CATEGORIES));
  }
}

export function getConfig(): PosConfig {
  initLocalDatabase();
  const stored = JSON.parse(localStorage.getItem(KEYS.config)!) as PosConfig;
  if (!stored.taxes) {
    stored.taxes = stored.tax_percent > 0
      ? [{ id: 'tax-legacy', name: 'Pajak', percent: stored.tax_percent, enabled: true }]
      : [];
  }
  stored.tax_profiles ??= stored.taxes.length
    ? [{ id: 'profile-default', name: 'Paket default', items: stored.taxes, enabled: true }]
    : [];
  stored.active_tax_profile_id ??= stored.tax_profiles[0]?.id ?? '';
  stored.theme ??= { background: '#f5f3ee', surface: '#fffefa', navigation: '#243c2e', text: '#28251f', accent: '#315d46' };
  stored.app_logo ??= '';
  stored.navbar_name ??= 'Lagota';
  stored.navbar_subtitle ??= 'Cafe POS';
  stored.navbar_logo ??= '';
  stored.receipt_logo ??= '';
  stored.ui_labels = { ...DEFAULT_UI_LABELS, ...(stored.ui_labels ?? {}) };
  return stored;
}

export function saveConfig(cfg: PosConfig): void {
  localStorage.setItem(KEYS.config, JSON.stringify(cfg));
}

export function getProducts(): Product[] {
  initLocalDatabase();
  const products = JSON.parse(localStorage.getItem(KEYS.products)!) as Product[];
  return products.map((product) => ({ ...product, recipe: product.recipe ?? [] }));
}

export function saveProducts(products: Product[]): void {
  localStorage.setItem(KEYS.products, JSON.stringify(products));
}

export function getInventory(): InventoryItem[] {
  initLocalDatabase();
  return JSON.parse(localStorage.getItem(KEYS.inventory)!) as InventoryItem[];
}

export function saveInventory(items: InventoryItem[]): void {
  localStorage.setItem(KEYS.inventory, JSON.stringify(items));
}

export function adjustInventoryForOrderItems(items: OrderItem[], direction: 'deduct' | 'restore'): { updated: InventoryItem[]; lowStock: InventoryItem[] } {
  const products = getProducts();
  const current = getInventory();
  if (!current.length) return { updated: current, lowStock: [] };
  const productMap = new Map(products.map((p) => [p.id, p]));
  const deltaByItemId = new Map<string, number>();

  for (const orderItem of items) {
    const product = productMap.get(orderItem.product_id);
    if (!product?.recipe?.length) continue;
    for (const ingredient of product.recipe) {
      if (!ingredient.item_id || ingredient.qty_used <= 0) continue;
      const amount = ingredient.qty_used * orderItem.qty * (direction === 'deduct' ? -1 : 1);
      deltaByItemId.set(ingredient.item_id, (deltaByItemId.get(ingredient.item_id) ?? 0) + amount);
    }
  }

  if (!deltaByItemId.size) return { updated: current, lowStock: [] };

  const now = new Date().toISOString();
  const updated = current.map((inv) => {
    const delta = deltaByItemId.get(inv.id);
    if (!delta) return inv;
    const nextStock = Math.round((inv.stock + delta) * 1000) / 1000;
    return { ...inv, stock: nextStock, updated_at: now };
  });
  saveInventory(updated);

  const lowStock = updated.filter((inv) => deltaByItemId.has(inv.id) && inv.stock <= inv.min_stock);
  return { updated, lowStock };
}

export function getCategories(): Category[] {
  initLocalDatabase();
  const categories = JSON.parse(localStorage.getItem(KEYS.categories)!) as Category[];
  return categories.map((category) => ({ ...category, types: category.types ?? [] }));
}

export function saveCategories(categories: Category[]): void {
  localStorage.setItem(KEYS.categories, JSON.stringify(categories));
}

export function getUsers(): UserAccount[] {
  initLocalDatabase();
  return JSON.parse(localStorage.getItem(KEYS.users)!) as UserAccount[];
}

export function saveUsers(users: UserAccount[]): void {
  localStorage.setItem(KEYS.users, JSON.stringify(users));
}

export function getPrinterRoutes(): PrinterRoute[] {
  initLocalDatabase();
  const stored = JSON.parse(localStorage.getItem(KEYS.routes)!) as PrinterRoute[];
  return stored.map((route) => ({
    ...route,
    enabled: route.enabled ?? true,
    receipt_style: route.receipt_style ?? DEFAULT_ROUTE_RECEIPT_STYLE,
  }));
}

export function savePrinterRoutes(routes: PrinterRoute[]): void {
  localStorage.setItem(KEYS.routes, JSON.stringify(routes));
}

export function getSessionUser(): UserAccount | null {
  const id = localStorage.getItem(KEYS.session);
  return id ? getUsers().find((user) => user.id === id) ?? null : null;
}

export function setSessionUser(user: UserAccount | null): void {
  if (user) localStorage.setItem(KEYS.session, user.id);
  else localStorage.removeItem(KEYS.session);
}

export function generateOrderNumber(existingOrdersCount: number): string {
  const now = new Date();
  const ymd = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('');
  const seq = String(existingOrdersCount + 1).padStart(4, '0');
  return `LGT-${getDeviceId()}-${ymd}-${seq}`;
}

export function getOrders(): Order[] {
  initLocalDatabase();
  const orders = JSON.parse(localStorage.getItem(KEYS.orders)!) as Order[];
  const expiredBefore = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const expired = orders.filter((order) => order.deleted_at && new Date(order.deleted_at).getTime() <= expiredBefore);
  if (expired.length) {
    const expiredIds = new Set(expired.map((order) => order.id));
    localStorage.setItem(KEYS.orders, JSON.stringify(orders.filter((order) => !expiredIds.has(order.id))));
    const allItems = JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[];
    localStorage.setItem(KEYS.orderItems, JSON.stringify(allItems.filter((item) => !expiredIds.has(item.order_id))));
    return orders.filter((order) => !expiredIds.has(order.id));
  }
  return orders;
}

export function getOrderItemsByOrderId(orderId: string): OrderItem[] {
  initLocalDatabase();
  const all = JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[];
  return all.filter((item) => item.order_id === orderId);
}

export function updateOrderItems(orderId: string, items: OrderItem[]): void {
  const currentItems = JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[];
  const retainedItems = currentItems.filter((item) => item.order_id !== orderId);
  localStorage.setItem(KEYS.orderItems, JSON.stringify([...retainedItems, ...items]));
}

export function saveOrderTransaction(order: Order, items: OrderItem[]): void {
  const orders = getOrders();
  const allItems = JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[];
  orders.unshift(order);
  allItems.push(...items);
  localStorage.setItem(KEYS.orders, JSON.stringify(orders));
  localStorage.setItem(KEYS.orderItems, JSON.stringify(allItems));
}

export function updateOrderTransaction(order: Order, items: OrderItem[]): void {
  const orders = getOrders().map((candidate) => candidate.id === order.id ? order : candidate);
  localStorage.setItem(KEYS.orders, JSON.stringify(orders));
  updateOrderItems(order.id, items);
}

export function updateOrderStatus(orderId: string, status: Order['status']): void {
  const orders = getOrders().map((order) => order.id === orderId ? { ...order, status } : order);
  localStorage.setItem(KEYS.orders, JSON.stringify(orders));
}

export function deleteOrder(orderId: string): void {
  const orders = getOrders();
  localStorage.setItem(KEYS.orders, JSON.stringify(orders.map((order) =>
    order.id === orderId && order.status === 'open' ? { ...order, deleted_at: new Date().toISOString() } : order
  )));
}

export function restoreOrder(orderId: string): void {
  const orders = getOrders();
  localStorage.setItem(KEYS.orders, JSON.stringify(orders.map((order) =>
    order.id === orderId ? { ...order, deleted_at: undefined } : order
  )));
}

export function resetSalesData(): void {
  localStorage.setItem(KEYS.orders, JSON.stringify([] as Order[]));
  localStorage.setItem(KEYS.orderItems, JSON.stringify([] as OrderItem[]));
}

export function resetSettingsToDefaults(): void {
  localStorage.setItem(KEYS.config, JSON.stringify({ ...DEFAULT_CONFIG, ui_labels: DEFAULT_UI_LABELS }));
  const defaultRoute: PrinterRoute = {
    id: 'route-kasir', name: 'Kasir', transport: 'lan', address: DEFAULT_CONFIG.printer_ip,
    port: DEFAULT_CONFIG.printer_port, paper_width_mm: DEFAULT_CONFIG.paper_width_mm,
    cut_mode: DEFAULT_CONFIG.cut_mode, feed_lines: DEFAULT_CONFIG.feed_lines,
    prints_receipt: true, category_ids: [], enabled: true, receipt_style: DEFAULT_ROUTE_RECEIPT_STYLE,
  };
  localStorage.setItem(KEYS.routes, JSON.stringify([defaultRoute]));
}

export function exportBackupJson(): string {
  initLocalDatabase();
  return JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      config: getConfig(),
      products: getProducts(),
      categories: getCategories(),
      inventory: getInventory(),
      printer_routes: getPrinterRoutes(),
      orders: getOrders(),
      order_items: JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[],
      members: JSON.parse(localStorage.getItem(KEYS.members)!) as Member[],
      users: getUsers(),
      device_id: localStorage.getItem(KEYS.deviceId),
    },
    null,
    2
  );
}

export interface ParsedBackup {
  config?: PosConfig;
  products?: Product[];
  categories?: Category[];
  routes?: PrinterRoute[];
  users?: UserAccount[];
  inventory?: InventoryItem[];
  orders?: Order[];
  order_items?: OrderItem[] | Record<string, OrderItem[]>;
}

function mergeOrdersAndInventoryFromData(incoming: {
  orders?: Order[];
  order_items?: OrderItem[] | Record<string, OrderItem[]>;
  inventory?: InventoryItem[];
}): { mergedOrders: number; mergedInventory: number } {
  const currentOrders = getOrders();
  const orderMap = new Map<string, Order>(currentOrders.map((o) => [o.id, o]));

  let mergedOrders = 0;
  for (const order of incoming.orders ?? []) {
    const existing = orderMap.get(order.id);
    const incomingTime = new Date(order.paid_at ?? order.created_at).getTime();
    const existingTime = existing ? new Date(existing.paid_at ?? existing.created_at).getTime() : -1;
    if (!existing || incomingTime >= existingTime) {
      orderMap.set(order.id, order);
      mergedOrders += 1;
    }
  }

  localStorage.setItem(KEYS.orders, JSON.stringify(Array.from(orderMap.values())));

  if (Array.isArray(incoming.order_items)) {
    const grouped = new Map<string, OrderItem[]>();
    for (const item of incoming.order_items) {
      const bucket = grouped.get(item.order_id) ?? [];
      bucket.push(item);
      grouped.set(item.order_id, bucket);
    }
    for (const [orderId, items] of grouped.entries()) {
      if (items.length) updateOrderItems(orderId, items);
    }
  } else if (incoming.order_items) {
    for (const [orderId, items] of Object.entries(incoming.order_items)) {
      if (Array.isArray(items) && items.length) {
        updateOrderItems(orderId, items);
      }
    }
  }

  const currentInv = getInventory();
  const invMap = new Map<string, InventoryItem>(currentInv.map((i) => [i.id, i]));
  let mergedInventory = 0;
  for (const item of incoming.inventory ?? []) {
    const existing = invMap.get(item.id);
    const incomingTs = new Date(item.updated_at ?? 0).getTime();
    const existingTs = existing ? new Date(existing.updated_at ?? 0).getTime() : -1;
    if (!existing || incomingTs >= existingTs) {
      invMap.set(item.id, item);
      mergedInventory += 1;
    }
  }
  saveInventory(Array.from(invMap.values()));

  return { mergedOrders, mergedInventory };
}

export function mergeOrdersAndInventoryFromBackup(backupJson: string): {
  mergedOrders: number;
  mergedInventory: number;
} {
  const incoming = JSON.parse(backupJson) as ParsedBackup;
  return mergeOrdersAndInventoryFromData(incoming);
}

export function buildLanSnapshot(): LanSyncSnapshot {
  initLocalDatabase();
  const allItems = JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[];
  return {
    device_id: getDeviceId(),
    exported_at: new Date().toISOString(),
    orders: getOrders(),
    order_items: allItems,
    inventory: getInventory(),
  };
}

export function applyLanSnapshotMerge(snapshot: LanSyncSnapshot): { mergedOrders: number; mergedInventory: number } {
  return mergeOrdersAndInventoryFromData(snapshot);
}

export async function pullLanSnapshot(baseUrl: string, pin: string): Promise<LanSyncSnapshot> {
  const url = `${baseUrl.trim().replace(/\/+$/, '')}/api/sync/snapshot`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-Sync-Pin': pin.trim() },
  });
  if (!res.ok) throw new Error(`Gagal tarik snapshot (${res.status})`);
  return (await res.json()) as LanSyncSnapshot;
}

export async function pushLanSnapshot(baseUrl: string, pin: string, payload: LanSyncSnapshot): Promise<void> {
  const url = `${baseUrl.trim().replace(/\/+$/, '')}/api/sync/push`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sync-Pin': pin.trim(),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Gagal kirim data (${res.status})`);
}

export function importBackupJson(json: string): { products: number; orders: number } {
  const backup = JSON.parse(json) as Partial<{
    config: PosConfig; products: Product[]; categories: Category[]; inventory: InventoryItem[]; printer_routes: PrinterRoute[];
    orders: Order[]; order_items: OrderItem[]; members: Member[]; users: UserAccount[]; device_id: string;
  }>;
  if (!backup.config || !Array.isArray(backup.products) || !Array.isArray(backup.orders) || !Array.isArray(backup.order_items)) {
    throw new Error('File bukan backup Lagota POS yang valid.');
  }
  if (!backup.products.every((product) => typeof product.name === 'string' && typeof product.category === 'string' && Number.isFinite(product.base_price))) {
    throw new Error('Data menu di backup tidak valid.');
  }
  if (backup.categories && !Array.isArray(backup.categories)) throw new Error('Data kategori di backup tidak valid.');
  if (backup.inventory && !Array.isArray(backup.inventory)) throw new Error('Data gudang di backup tidak valid.');
  if (backup.printer_routes && !Array.isArray(backup.printer_routes)) throw new Error('Data rute printer di backup tidak valid.');

  localStorage.setItem(KEYS.config, JSON.stringify(backup.config));
  localStorage.setItem(KEYS.products, JSON.stringify(backup.products));
  localStorage.setItem(KEYS.categories, JSON.stringify(backup.categories ?? DEFAULT_CATEGORIES));
  localStorage.setItem(KEYS.inventory, JSON.stringify(backup.inventory ?? []));
  localStorage.setItem(KEYS.orders, JSON.stringify(backup.orders));
  localStorage.setItem(KEYS.orderItems, JSON.stringify(backup.order_items));
  localStorage.setItem(KEYS.members, JSON.stringify(backup.members ?? []));
  if (backup.printer_routes) localStorage.setItem(KEYS.routes, JSON.stringify(backup.printer_routes));
  if (backup.users?.length) localStorage.setItem(KEYS.users, JSON.stringify(backup.users));
  if (backup.device_id) localStorage.setItem(KEYS.deviceId, backup.device_id);
  return { products: backup.products.length, orders: backup.orders.length };
}