import type { Member, Order, OrderItem, PosConfig, Product } from './schema';
import { DEFAULT_CONFIG, SEED_PRODUCTS } from './seed';

const KEYS = {
  config: 'lagota_pos_config_v1',
  products: 'lagota_pos_products_v1',
  members: 'lagota_pos_members_v1',
  orders: 'lagota_pos_orders_v1',
  orderItems: 'lagota_pos_order_items_v1',
  deviceId: 'lagota_pos_device_id_v1',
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
      orders: getOrders(),
      order_items: JSON.parse(localStorage.getItem(KEYS.orderItems)!) as OrderItem[],
    },
    null,
    2
  );
}