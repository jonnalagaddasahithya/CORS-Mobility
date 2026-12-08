// Persists the logged-in session (server address, token, user) and the last server address.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Session } from '../types/fleet';

const SESSION_KEY = 'fleet_session_v1';
const HOST_KEY = 'fleet_server_host_v1';
// localhost works for a phone on USB after `adb reverse tcp:3000 tcp:3000`.
// Over Wi-Fi, type the PC's address instead (e.g. 192.168.90.49:3000); it is remembered after login.
export const DEFAULT_HOST = 'localhost:3000';

export async function loadSession(): Promise<Session | null> {
  try {
    const raw = await AsyncStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    return s && s.token && s.user && s.host ? s : null;
  } catch {
    return null;
  }
}

export async function saveSession(session: Session): Promise<void> {
  try {
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(session));
    await AsyncStorage.setItem(HOST_KEY, session.host);
  } catch {}
}

export async function clearSession(): Promise<void> {
  try {
    await AsyncStorage.removeItem(SESSION_KEY);
  } catch {}
}

export async function loadLastHost(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(HOST_KEY)) || DEFAULT_HOST;
  } catch {
    return DEFAULT_HOST;
  }
}
