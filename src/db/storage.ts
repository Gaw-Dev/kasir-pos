import type { Category, Member, Order, OrderItem, PosConfig, PrinterRoute, Product, UserAccount } from './schema';
import { DEFAULT_CONFIG, SEED_PRODUCTS } from './seed';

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
};

const DEFAULT_CATEGORIES: Category[] = [
  { id: 'hot_coffee', name: 'Hot Coffee' },
  { id: 'iced_coffee', name: 'Iced Coffee' },
  { id: 'black_coffee', name: 'Black Coffee' },
  { id: 'flavored_coffee', name: 'Flavored Coffee' },
  { id: 'milk_drinks', name: 'Milk Drinks' },
  { id: 'special_teas', name: 'Special Teas' },
  { id: 'bottled_250ml', name: 'Botol 250ml' },
  { id: 'bottled_1l', name: 'Botol 1L' },
];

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
    localStorage.setItem(KEYS.config, JSON.stringify(DEFAULT_CONFIG));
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
}

export function getConfig(): PosConfig {
  initLocalDatabase();
  return JSON.parse(localStorage.getItem(KEYS.config)!) as PosConfig;
}

export function saveConfig(cfg: PosConfig): void {
  localStorage.setItem(KEYS.config, JSON.stringify(cfg));
}

export function getProducts(): Product[] {
  initLocalDatabase();
  return JSON.parse(localStorage.getItem(KEYS.products)!) as Product[];
}

export function saveProducts(products: Product[]): void {
  localStorage.setItem(KEYS.products, JSON.stringify(products));
}

export function getCategories(): Category[] {
  initLocalDatabase();
  return JSON.parse(localStorage.getItem(KEYS.categories)!) as Category[];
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
  return JSON.parse(localStorage.getItem(KEYS.routes)!) as PrinterRoute[];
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
  return JSON.parse(localStorage.getItem(KEYS.orders)!) as Order[];
}

export function getOrderItemsByOrderId(orderId: string): OrderItem[] {
  initLocalDatabase();
  const all = JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[];
  return all.filter((item) => item.order_id === orderId);
}

export function saveOrderTransaction(order: Order, items: OrderItem[]): void {
  const orders = getOrders();
  const allItems = JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[];
  orders.unshift(order);
  allItems.push(...items);
  localStorage.setItem(KEYS.orders, JSON.stringify(orders));
  localStorage.setItem(KEYS.orderItems, JSON.stringify(allItems));
}

export function exportBackupJson(): string {
  initLocalDatabase();
  return JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      config: getConfig(),
      products: getProducts(),
      categories: getCategories(),
      printer_routes: getPrinterRoutes(),
      orders: getOrders(),
      order_items: JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[],
    },
    null,
    2
  );
}
