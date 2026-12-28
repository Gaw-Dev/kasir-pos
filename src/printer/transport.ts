import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PosConfig, PrinterRoute } from '../db/schema';
import { buildEscPosTestCut } from './escpos';

export interface PrintResult {
  ok: boolean;
  message: string;
}

interface EscPosPrinterPlugin {
  printTcp(options: {
    host: string;
    port: number;
    base64Data: string;
    timeoutMs?: number;
  }): Promise<PrintResult>;
  printBluetooth(options: {
    macAddress: string;
    base64Data: string;
  }): Promise<PrintResult>;
  listBluetoothDevices(): Promise<{ devices: PairedBluetoothDevice[] }>;
}

export interface PairedBluetoothDevice {
  name: string;
  address: string;
}

const EscPosPrinter = registerPlugin<EscPosPrinterPlugin>('EscPosPrinter');

export async function listPairedBluetoothDevices(): Promise<PairedBluetoothDevice[]> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('Daftar printer Bluetooth tersedia di aplikasi Android. Pasangkan printer melalui pengaturan Bluetooth HP.');
  }
  const result = await EscPosPrinter.listBluetoothDevices();
  return result.devices;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    const chars: string[] = [];
    for (let j = 0; j < chunk.length; j++) {
      chars.push(String.fromCharCode(chunk[j]));
    }
    binary += chars.join('');
  }
  return btoa(binary);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}


export async function printRawBytes(
  config: PosConfig,
  bytes: Uint8Array,
  route?: PrinterRoute
): Promise<PrintResult> {
  if (!Capacitor.isNativePlatform()) {
    return {
      ok: false,
      message: `Mode browser/dev: ${bytes.length} byte ESC/POS siap (auto-cut ${config.cut_mode}). Install APK di Android untuk cetak langsung.`,
    };
  }

  const transport = route?.transport ?? config.printer_transport;
  const address = (route?.address ?? config.printer_ip).trim();
  const port = route?.port ?? config.printer_port;

  try {
    if (transport === 'lan') {
      return await EscPosPrinter.printTcp({
        host: address,
        port: port || 9100,
        base64Data: uint8ToBase64(bytes),
        timeoutMs: bytes.length > 2048 ? 9000 : 4000,
      });
    }

    if (transport === 'bluetooth') {
      return await EscPosPrinter.printBluetooth({
        macAddress: address,
        base64Data: uint8ToBase64(bytes),
      });
    }

    return {
      ok: false,
      message: 'Transport USB OTG belum diaktifkan di bridge ini.',
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `Error native printer: ${detail}`,
    };
  }
}

export async function testCutPrinter(config: PosConfig): Promise<PrintResult> {
  const bytes = buildEscPosTestCut(config);
  return printRawBytes(config, bytes);
}