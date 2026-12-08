import AsyncStorage from '@react-native-async-storage/async-storage';
import { NtripConfig, ReceiverConfig } from '../types';
import { DEFAULT_RECEIVER } from './BluetoothRTKService';

export interface PrecisionSettings {
  corsEnabled: boolean;
  ntrip: NtripConfig;
  receiverEnabled: boolean;
  receiver: ReceiverConfig;
}

export const DEFAULT_SETTINGS: PrecisionSettings = {
  corsEnabled: false,
  ntrip: { host: '', port: 2101, mountpoint: '', username: '', password: '' },
  receiverEnabled: false,
  receiver: DEFAULT_RECEIVER,
};

const KEY = 'precision_settings_v1';

export async function loadSettings(): Promise<PrecisionSettings> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      ntrip: { ...DEFAULT_SETTINGS.ntrip, ...parsed.ntrip },
      receiver: { ...DEFAULT_SETTINGS.receiver, ...parsed.receiver },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(s: PrecisionSettings): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(s));
  } catch {}
}
