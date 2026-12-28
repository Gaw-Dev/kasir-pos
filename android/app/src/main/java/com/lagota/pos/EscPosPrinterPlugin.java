package com.lagota.pos;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.JSArray;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "EscPosPrinter",
    permissions = {
        @Permission(
            alias = "bluetooth",
            strings = {
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_SCAN
            }
        )
    }
)
public class EscPosPrinterPlugin extends Plugin {

    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void printTcp(PluginCall call) {
        String host = call.getString("host", "");
        int port = call.getInt("port", 9100);
        String base64Data = call.getString("base64Data", "");
        int timeoutMs = call.getInt("timeoutMs", 4000);

        if (host.isEmpty() || base64Data.isEmpty()) {
            call.reject("Host atau data ESC/POS kosong");
            return;
        }

        executor.execute(() -> {
            try {
                byte[] raw = Base64.decode(base64Data, Base64.DEFAULT);
                try (Socket socket = new Socket()) {
                    socket.connect(new InetSocketAddress(host, port), timeoutMs);
                    OutputStream out = socket.getOutputStream();
                    out.write(raw);
                    out.flush();
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("message", "Terkirim ke Epson LAN " + host + ":" + port);
                call.resolve(res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("message", "Gagal LAN print: " + e.getMessage());
                call.resolve(res);
            }
        });
    }

    @PluginMethod
    public void printBluetooth(PluginCall call) {
        String mac = call.getString("macAddress", "");
        String base64Data = call.getString("base64Data", "");

        if (mac.isEmpty() || base64Data.isEmpty()) {
            call.reject("MAC address Bluetooth atau data kosong");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasBluetoothPermissions()) {
            requestPermissionForAlias("bluetooth", call, "bluetoothPermissionCallback");
            return;
        }

        executeBluetoothPrint(call, mac, base64Data);
    }

    @PluginMethod
    public void listBluetoothDevices(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasBluetoothPermissions()) {
            requestPermissionForAlias("bluetooth", call, "bluetoothListPermissionCallback");
            return;
        }
        resolveBluetoothDevices(call);
    }

    @PermissionCallback
    private void bluetoothListPermissionCallback(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasBluetoothPermissions()) {
            call.reject("Izin Bluetooth ditolak; izinkan akses perangkat terdekat untuk memilih printer.");
            return;
        }
        resolveBluetoothDevices(call);
    }

    private void resolveBluetoothDevices(PluginCall call) {
        try {
            BluetoothAdapter adapter = resolveBluetoothAdapter();
            if (adapter == null) {
                call.reject("Perangkat tidak punya Bluetooth");
                return;
            }
            if (!adapter.isEnabled()) {
                call.reject("Aktifkan Bluetooth HP terlebih dahulu");
                return;
            }

            JSArray devices = new JSArray();
            for (BluetoothDevice device : adapter.getBondedDevices()) {
                JSObject entry = new JSObject();
                entry.put("name", device.getName() == null ? "Printer Bluetooth" : device.getName());
                entry.put("address", device.getAddress());
                devices.put(entry);
            }
            JSObject result = new JSObject();
            result.put("devices", devices);
            call.resolve(result);
        } catch (SecurityException e) {
            call.reject("Izin Bluetooth kurang: " + e.getMessage());
        } catch (Exception e) {
            call.reject("Gagal membaca perangkat Bluetooth: " + e.getMessage());
        }
    }

    @PermissionCallback
    private void bluetoothPermissionCallback(PluginCall call) {
        String mac = call.getString("macAddress", "");
        String base64Data = call.getString("base64Data", "");

        if (mac.isEmpty() || base64Data.isEmpty()) {
            call.reject("MAC address Bluetooth atau data kosong");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasBluetoothPermissions()) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("message", "Izin Bluetooth (CONNECT/SCAN) ditolak");
            call.resolve(res);
            return;
        }

        executeBluetoothPrint(call, mac, base64Data);
    }

    private boolean hasBluetoothPermissions() {
        return getPermissionState("bluetooth") == PermissionState.GRANTED;
    }

    private BluetoothAdapter resolveBluetoothAdapter() {
        Context context = getContext();
        if (context == null) {
            return null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            BluetoothManager manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
            return manager != null ? manager.getAdapter() : null;
        }
        return BluetoothAdapter.getDefaultAdapter();
    }

    private void executeBluetoothPrint(PluginCall call, String mac, String base64Data) {
        executor.execute(() -> {
            BluetoothSocket socket = null;
            try {
                byte[] raw = Base64.decode(base64Data, Base64.DEFAULT);
                BluetoothAdapter adapter = resolveBluetoothAdapter();
                if (adapter == null) {
                    throw new IllegalStateException("Perangkat tidak punya Bluetooth");
                }
                if (!adapter.isEnabled()) {
                    throw new IllegalStateException("Bluetooth perangkat masih mati");
                }

                BluetoothDevice device = adapter.getRemoteDevice(mac);
                socket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                adapter.cancelDiscovery();
                socket.connect();

                OutputStream out = socket.getOutputStream();
                int chunkSize = 256;
                for (int offset = 0; offset < raw.length; offset += chunkSize) {
                    int len = Math.min(chunkSize, raw.length - offset);
                    out.write(raw, offset, len);
                    out.flush();
                    if (offset + len < raw.length) {
                        try {
                            Thread.sleep(15L);
                        } catch (InterruptedException ie) {
                            Thread.currentThread().interrupt();
                            break;
                        }
                    }
                }

                // Beri waktu printer menguras buffer sebelum RFCOMM ditutup
                try {
                    Thread.sleep(150L);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("message", "Terkirim ke Epson Bluetooth " + mac);
                call.resolve(res);
            } catch (SecurityException se) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("message", "Izin Bluetooth kurang: " + se.getMessage());
                call.resolve(res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("message", "Gagal BT print: " + e.getMessage());
                call.resolve(res);
            } finally {
                if (socket != null) {
                    try { socket.close(); } catch (Exception ignored) {}
                }
            }
        });
    }
}
