import type { PosConfig, Product } from './schema';

export const DEFAULT_CONFIG: PosConfig = {
  id: 1,
  outlet_name: 'Lagota Cafe & Roastery',
  outlet_address: 'Jl. Contoh Roastery No. 1',
  receipt_header: 'Freshly Roasted • Local Beans',
  receipt_footer: 'Terima kasih sudah mampir!',
  tax_percent: 0,
  enable_pos: 1,
  enable_members: 1,
  printer_transport: 'lan',
  printer_ip: '192.168.1.200',
  printer_port: 9100,
  paper_width_mm: 80,
  cut_mode: 'partial',
  feed_lines: 4,
};

export const SEED_PRODUCTS: Omit<Product, 'id'>[] = [
  { sku: 'HC-01', name: 'Espresso / Americano Hot', category: 'hot_coffee', base_price: 20000, is_active: 1 },
  { sku: 'IC-01', name: 'Iced Americano', category: 'iced_coffee', base_price: 23000, is_active: 1 },
  { sku: 'BC-01', name: 'Filter Black Coffee', category: 'black_coffee', base_price: 26000, is_active: 1 },
  { sku: 'FC-01', name: 'Caramel / Vanilla Coffee', category: 'flavored_coffee', base_price: 28000, is_active: 1 },
  { sku: 'MK-01', name: 'Cafe Latte / Milk Drink', category: 'milk_drinks', base_price: 28000, is_active: 1 },
  { sku: 'ST-01', name: 'Special Tea', category: 'special_teas', base_price: 22000, is_active: 1 },
  { sku: 'B250-01', name: 'Bottled Coffee 250ml', category: 'bottled_250ml', base_price: 38000, is_active: 1 },
  { sku: 'B1L-01', name: 'Bottled Coffee 1 Liter', category: 'bottled_1l', base_price: 115000, is_active: 1 },
];