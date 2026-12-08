// BluetoothRTKService.ts
//
// BLE link to an external RTK GNSS receiver (u-blox ZED-F9P / UM980 boards with a BLE
// UART bridge, e.g. ArduSimple BT, SparkFun RTK, Emlid in BLE mode).
//
//  * receives NMEA (GGA/GST/RMC) on the notify characteristic -> RTKFix
//  * writes RTCM 3 correction bytes from the CORS NTRIP stream to the write characteristic
//
// UUID defaults are the common HM-10/"FFE0" UART bridge. Nordic UART (NUS) receivers use
//   service 6e400001-b5a3-f393-e0a9-e50e24dcca9e, RX(write) ...0002, TX(notify) ...0003.
// Configure them in the app's CORS / RTK panel.

import { BleManager, Device, Subscription } from 'react-native-ble-plx';
import { Buffer } from 'buffer';
import { ReceiverConfig, RTKFix, Unsubscribe } from '../types';
import { NmeaState } from './NmeaParser';

export const DEFAULT_RECEIVER: ReceiverConfig = {
  deviceName: 'ZED-F9P',
  serviceUUID: '0000ffe0-0000-1000-8000-00805f9b34fb',
  rxCharacteristicUUID: '0000ffe1-0000-1000-8000-00805f9b34fb',
  txCharacteristicUUID: '0000ffe1-0000-1000-8000-00805f9b34fb',
};

let manager: BleManager | null = null;
function getManager(): BleManager {
  if (!manager) manager = new BleManager();
  return manager;
}

export type ReceiverStatus = 'scanning' | 'connected' | 'disconnected' | 'error';

export interface RTKLink {
  stop: Unsubscribe;
  /** Forward RTCM correction bytes to the receiver. */
  writeCorrections: (bytes: Uint8Array) => void;
}

export function startRTKStream(
  config: ReceiverConfig,
  onFix: (fix: RTKFix) => void,
  onStatus: (status: ReceiverStatus, detail?: string) => void,
): RTKLink {
  const ble = getManager();
  let device: Device | null = null;
  let subscription: Subscription | null = null;
  let disconnectSub: Subscription | null = null;
  let stopped = false;
  let nmeaBuffer = '';
  const nmea = new NmeaState();

  // Serialised write queue so RTCM frames are delivered in order.
  let chunkSize = 20;
  const queue: Uint8Array[] = [];
  let writing = false;

  const pump = async () => {
    if (writing || !device) return;
    writing = true;
    try {
      while (queue.length && device && !stopped) {
        const bytes = queue.shift()!;
        for (let i = 0; i < bytes.length; i += chunkSize) {
          const part = bytes.subarray(i, i + chunkSize);
          await device.writeCharacteristicWithoutResponseForService(
            config.serviceUUID,
            config.txCharacteristicUUID,
            Buffer.from(part).toString('base64'),
          );
        }
      }
    } catch (e) {
      onStatus('error', `RTCM write failed: ${e instanceof Error ? e.message : String(e)}`);
      queue.length = 0;
    } finally {
      writing = false;
    }
  };

  const connect = () => {
    if (stopped) return;
    onStatus('scanning');
    ble.startDeviceScan(null, null, async (error, scanned) => {
      if (error) {
        onStatus('error', error.message);
        return;
      }
      const name = scanned?.name ?? scanned?.localName ?? '';
      if (!scanned || !name.startsWith(config.deviceName)) return;
      ble.stopDeviceScan();
      try {
        device = await scanned.connect({ requestMTU: 247 });
        chunkSize = Math.max(20, (device.mtu ?? 23) - 3);
        await device.discoverAllServicesAndCharacteristics();
        onStatus('connected', name);

        disconnectSub = device.onDisconnected(() => {
          subscription?.remove();
          device = null;
          onStatus('disconnected');
          if (!stopped) setTimeout(connect, 2000);
        });

        subscription = device.monitorCharacteristicForService(
          config.serviceUUID,
          config.rxCharacteristicUUID,
          (err, ch) => {
            if (err || !ch?.value) return;
            nmeaBuffer += Buffer.from(ch.value, 'base64').toString('latin1');
            const lines = nmeaBuffer.split('\n');
            nmeaBuffer = lines.pop() ?? '';
            if (nmeaBuffer.length > 4096) nmeaBuffer = '';
            for (const raw of lines) {
              const fix = nmea.push(raw.trim());
              if (fix) onFix(fix);
            }
          },
        );
      } catch (e) {
        onStatus('error', e instanceof Error ? e.message : String(e));
        device = null;
        if (!stopped) setTimeout(connect, 3000);
      }
    });
  };

  connect();

  return {
    writeCorrections: (bytes) => {
      if (!device) return;
      queue.push(bytes);
      if (queue.length > 64) queue.splice(0, queue.length - 64); // drop stale corrections
      pump();
    },
    stop: () => {
      stopped = true;
      ble.stopDeviceScan();
      subscription?.remove();
      disconnectSub?.remove();
      device?.cancelConnection().catch(() => {});
      device = null;
    },
  };
}
