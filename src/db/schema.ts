export type ProductCategory = string;

export type PrinterTransport = 'lan' | 'bluetooth' | 'usb';
export type CutMode = 'partial' | 'full';
export type ReceiptAlignment = 'left' | 'center' | 'right';

export interface TaxItem {
  id: string;
  name: string;
  percent: number;
  enabled: boolean;
}

export interface ReceiptSectionSettings {
  align: ReceiptAlignment;
  size: 1 | 2 | 3;
  bold: boolean;
  enabled: boolean;
}

export interface RouteReceiptSettings {
  header: ReceiptSectionSettings;
  order_info: ReceiptSectionSettings;
  items: ReceiptSectionSettings;
  totals: ReceiptSectionSettings;
  footer: ReceiptSectionSettings;
  show_item_price: boolean;
}

export interface PosTheme {
  background: string;
  surface: string;
  navigation: string;
  text: string;
  accent: string;
}

export interface PosConfig {
  id: number;
  outlet_name: string;
  outlet_address: string;
  receipt_header: string;
  receipt_footer: string;
  tax_percent: number;
  enable_pos: number;
  enable_members: number;
  printer_transport: PrinterTransport;
  printer_ip: string;
  printer_port: number;
  paper_width_mm: 58 | 80;
  cut_mode: CutMode;
  feed_lines: number;
  taxes?: TaxItem[];
  theme?: PosTheme;
  app_logo?: string;
  navbar_name?: string;
  navbar_subtitle?: string;
  navbar_logo?: string;
  receipt_logo?: string;
}

export interface Product {
  id: number;
  sku: string;
  name: string;
  category: ProductCategory;
  category_type_id?: string;
  base_price: number;
  is_active: number;
  image_data?: string;
}

export interface Category {
  id: string;
  name: string;
  image_data?: string;
  types?: CategoryType[];
}

export interface CategoryType {
  id: string;
  name: string;
}

export interface UserAccount {
  id: string;
  username: string;
  display_name: string;
  password: string;
  role: 'admin' | 'cashier';
}

export interface PrinterRoute {
  id: string;
  name: string;
  transport: Exclude<PrinterTransport, 'usb'>;
  address: string;
  port: number;
  paper_width_mm: 58 | 80;
  cut_mode: CutMode;
  feed_lines: number;
  prints_receipt: boolean;
  category_ids: string[];
  enabled?: boolean;
  receipt_style?: RouteReceiptSettings;
}

export interface Member {
  id: number;
  name: string;
  phone: string;
  points: number;
}

export interface Order {
  id: string;
  order_number: string;
  member_id: number | null;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  payment_method: 'cash' | 'qris' | 'transfer';
  paid_amount: number;
  change_amount: number;
  status: 'open' | 'paid' | 'void';
  created_at: string;
  deleted_at?: string;
  cashier_user_id?: string;
  cashier_username?: string;
  cashier_name?: string;
  paid_at?: string;
  customer_name?: string;
  waiter_name?: string;
  reservation_name?: string;
  taxes?: TaxItem[];
}

export interface OrderItem {
  id: string;
  order_id: string;
  product_id: number;
  product_name: string;
  category?: ProductCategory;
  variant_note: string;
  note?: string;
  qty: number;
  unit_price: number;
  line_total: number;
  sent_qty_by_route?: Record<string, number>;
}

export const SQLITE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  outlet_name TEXT NOT NULL,
  outlet_address TEXT NOT NULL,
  receipt_header TEXT NOT NULL,
  receipt_footer TEXT NOT NULL,
  tax_percent REAL NOT NULL DEFAULT 0,
  enable_pos INTEGER NOT NULL DEFAULT 1,
  enable_members INTEGER NOT NULL DEFAULT 1,
  printer_transport TEXT NOT NULL DEFAULT 'lan',
  printer_ip TEXT NOT NULL DEFAULT '192.168.1.200',
  printer_port INTEGER NOT NULL DEFAULT 9100,
  paper_width_mm INTEGER NOT NULL DEFAULT 80,
  cut_mode TEXT NOT NULL DEFAULT 'partial',
  feed_lines INTEGER NOT NULL DEFAULT 4
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  base_price REAL NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  points INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_number TEXT UNIQUE NOT NULL,
  member_id INTEGER,
  subtotal REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL,
  payment_method TEXT NOT NULL,
  paid_amount REAL NOT NULL,
  change_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'paid',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  product_name TEXT NOT NULL,
  variant_note TEXT,
  qty INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  line_total REAL NOT NULL
);
`;
