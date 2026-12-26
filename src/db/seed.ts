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
  { sku: 'MKN-01', name: 'Nasi Putih', category: 'makanan', category_type_id: 'nasi', base_price: 6000, is_active: 1 },
  { sku: 'MKN-02', name: 'Lauk Pilihan', category: 'makanan', category_type_id: 'lauk', base_price: 15000, is_active: 1 },
  { sku: 'MKN-03', name: 'Mie Goreng', category: 'makanan', category_type_id: 'mie', base_price: 18000, is_active: 1 },
  { sku: 'MNM-01', name: 'Kopi', category: 'minuman', category_type_id: 'kopi', base_price: 15000, is_active: 1 },
  { sku: 'MNM-02', name: 'Milk Drink', category: 'minuman', category_type_id: 'milk', base_price: 18000, is_active: 1 },
  { sku: 'MNM-03', name: 'Minuman Non Kopi', category: 'minuman', category_type_id: 'non_kopi', base_price: 15000, is_active: 1 },
  { sku: 'CMN-01', name: 'Gorengan', category: 'cemilan', category_type_id: 'gorengan', base_price: 10000, is_active: 1 },
  { sku: 'CMN-02', name: 'Menu Bakar', category: 'cemilan', category_type_id: 'bakar', base_price: 15000, is_active: 1 },
];
