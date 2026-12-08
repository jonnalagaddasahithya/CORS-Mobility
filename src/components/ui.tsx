// Small shared UI kit for the fleet screens (dark theme matching the web dashboard).
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import { VEHICLE_TYPES, STATUS_EMOJI } from '../../shared/vehicleTypes';
import type { VehicleStatus, VehicleTypeId } from '../../shared/vehicleTypes';
import { authApi } from '../services/api';

export const colors = {
  bg: '#0F172A',
  panel: '#1E293B',
  panelDark: '#111A2E',
  border: '#334155',
  text: '#F8FAFC',
  muted: '#94A3B8',
  dim: '#64748B',
  accent: '#38BDF8',
  primary: '#0284C7',
  green: '#34D399',
  amber: '#FBBF24',
  red: '#F87171',
};

export function Btn({
  title,
  onPress,
  variant = 'default',
  disabled,
  loading,
  style,
  small,
}: {
  title: string;
  onPress: () => void;
  variant?: 'default' | 'primary' | 'danger' | 'ghost' | 'active';
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
  small?: boolean;
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled || loading}
      style={[s.btn, small && s.btnSmall, s[`btn_${variant}`], (disabled || loading) && s.btnDisabled, style]}
      accessibilityRole="button"
    >
      {loading ? <ActivityIndicator color="#fff" size="small" /> : <Text style={[s.btnText, small && s.btnTextSmall]}>{title}</Text>}
    </TouchableOpacity>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor={colors.dim} style={s.input} autoCorrect={false} {...props} />
    </View>
  );
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <View style={s.error}>
      <Text style={s.errorText}>{message}</Text>
    </View>
  );
}

const STATUS_STYLE: Record<VehicleStatus, { bg: string; fg: string; label: string }> = {
  moving: { bg: '#02261C', fg: colors.green, label: 'Moving' },
  idle: { bg: '#332600', fg: colors.amber, label: 'Idle' },
  offline: { bg: '#311313', fg: colors.red, label: 'Offline' },
};

export function StatusChip({ status }: { status: VehicleStatus }) {
  const st = STATUS_STYLE[status];
  return (
    <View style={[s.chip, { backgroundColor: st.bg }]}>
      <Text style={[s.chipText, { color: st.fg }]}>
        {STATUS_EMOJI[status]} {st.label}
      </Text>
    </View>
  );
}

const AVAILABILITY_STYLE: Record<string, { bg: string; fg: string; label: string }> = {
  available: { bg: '#02261C', fg: colors.green, label: '✅ Available' },
  in_use: { bg: '#0C2A44', fg: colors.accent, label: '🏍️ In use' },
  maintenance: { bg: '#332600', fg: colors.amber, label: '🔧 Maintenance' },
};

/** Whether a shared vehicle can be taken right now. */
export function AvailabilityChip({ availability }: { availability: string }) {
  const st = AVAILABILITY_STYLE[availability] || AVAILABILITY_STYLE.available;
  return (
    <View style={[s.chip, { backgroundColor: st.bg }]}>
      <Text style={[s.chipText, { color: st.fg }]}>{st.label}</Text>
    </View>
  );
}

export function RoleBadge({ role }: { role: 'admin' | 'user' }) {
  return (
    <View style={[s.chip, { backgroundColor: role === 'admin' ? '#4C1D95' : '#064E3B' }]}>
      <Text style={[s.chipText, { color: role === 'admin' ? '#DDD6FE' : '#A7F3D0' }]}>{role.toUpperCase()}</Text>
    </View>
  );
}

export function VehicleTypePicker({ value, onChange }: { value: VehicleTypeId; onChange: (t: VehicleTypeId) => void }) {
  return (
    <View style={s.typeGrid}>
      {VEHICLE_TYPES.map((t) => (
        <TouchableOpacity
          key={t.id}
          style={[s.typeOption, value === t.id && s.typeOptionSelected]}
          onPress={() => onChange(t.id)}
          accessibilityLabel={t.label}
        >
          <Text style={s.typeEmoji}>{t.emoji}</Text>
          <Text style={[s.typeLabel, value === t.id && { color: '#fff' }]} numberOfLines={1}>
            {t.label}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

/** Navigation tabs: same pill style as the web dashboard's top bar (.nav-tab). */
export function TabBar<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: Array<[T, string]>;
  value: T;
  onChange: (t: T) => void;
}) {
  return (
    <View style={s.tabBar}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabBarInner}>
        {tabs.map(([id, label]) => (
          <TouchableOpacity
            key={id}
            style={[s.tab, value === id && s.tabActive]}
            onPress={() => onChange(id)}
            accessibilityRole="tab"
            accessibilityState={{ selected: value === id }}
          >
            <Text style={[s.tabText, value === id && s.tabTextActive]} numberOfLines={1}>
              {label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  );
}

/** The ⚡ brand square used on the web dashboard (.brand-icon). */
export function BrandIcon({ size = 34 }: { size?: number }) {
  return (
    <View style={[s.headerIcon, { width: size, height: size, borderRadius: size * 0.3 }]}>
      <Text style={{ fontSize: size * 0.52 }}>⚡</Text>
    </View>
  );
}

/** Checkbox row (.checkbox-row on the web). */
export function CheckRow({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <TouchableOpacity
      style={s.checkRow}
      onPress={() => onChange(!value)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: value }}
    >
      <View style={[s.checkBox, value && s.checkBoxOn]}>{value ? <Text style={s.checkMark}>✓</Text> : null}</View>
      <Text style={s.checkLabel}>{label}</Text>
    </TouchableOpacity>
  );
}

export type ServerHealth = 'checking' | 'online' | 'no-db' | 'offline';

/** Polls GET /api/health on the given server: is it reachable, and is MongoDB connected? */
export function useServerHealth(host: string, intervalMs = 10000): ServerHealth {
  const [health, setHealth] = useState<ServerHealth>('checking');
  useEffect(() => {
    if (!host.trim()) {
      setHealth('offline');
      return;
    }
    let alive = true;
    const check = () =>
      authApi
        .health(host)
        .then((h) => alive && setHealth(h.database === 'connected' ? 'online' : 'no-db'))
        .catch(() => alive && setHealth('offline'));
    setHealth('checking');
    const first = setTimeout(check, 400); // small debounce while the address is being typed
    const timer = setInterval(check, intervalMs);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [host, intervalMs]);
  return health;
}

const HEALTH_STYLE: Record<ServerHealth, { bg: string; fg: string; border: string; label: string }> = {
  checking: { bg: colors.panel, fg: colors.muted, border: colors.border, label: 'Checking…' },
  online: { bg: '#02261C', fg: colors.green, border: '#059669', label: 'Live · DB connected' },
  'no-db': { bg: '#332600', fg: colors.amber, border: '#B45309', label: 'Server up · DB down' },
  offline: { bg: '#311313', fg: colors.red, border: '#DC2626', label: 'Offline' },
};

/** Status pill like the web's .status-pill (live / offline), showing the database connection. */
export function ConnectionPill({ host, compact }: { host: string; compact?: boolean }) {
  const health = useServerHealth(host);
  const st = HEALTH_STYLE[health];
  return (
    <View style={[s.pill, { backgroundColor: st.bg, borderColor: st.border }]} accessibilityLabel={`Server ${st.label}`}>
      <View style={[s.pillDot, { backgroundColor: st.fg }]} />
      <Text style={[s.pillText, { color: st.fg }]} numberOfLines={1}>
        {compact ? (health === 'online' ? 'Live' : health === 'no-db' ? 'DB down' : st.label) : st.label}
      </Text>
    </View>
  );
}

export function Header({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <View style={s.header}>
      <BrandIcon />
      <View style={{ flex: 1 }}>
        <Text style={s.headerTitle} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>{subtitle}</View> : null}
      </View>
      {right}
    </View>
  );
}

export function Empty({ text }: { text: string }) {
  return (
    <View style={s.empty}>
      <Text style={s.emptyText}>{text}</Text>
    </View>
  );
}

export function Screen({ children }: { children: React.ReactNode }) {
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, gap: 10 }} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

export function fmtMeters(m: number | null | undefined): string {
  if (m == null || !isFinite(m)) return '—';
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
}

export function timeAgo(d: string | null | undefined): string {
  if (!d) return 'never';
  const sec = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
  return `${Math.round(sec / 86400)} d ago`;
}

export function fmtCoord(p: { latitude: number; longitude: number } | null | undefined): string {
  return p ? `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}` : '—';
}

/** 8 decimal places ≈ 1 mm: enough to show a centimetre-level (RTK) position without rounding it away. */
export function fmtCoordPrecise(p: { latitude: number; longitude: number } | null | undefined): string {
  return p ? `${p.latitude.toFixed(8)}, ${p.longitude.toFixed(8)}` : '—';
}

/** Accuracy: "±2 cm" for RTK-level fixes, "±3.4 m" otherwise. */
export function fmtAccuracy(m: number | null | undefined): string {
  if (m == null || !isFinite(m)) return '±?';
  return m < 1 ? `±${Math.max(1, Math.round(m * 100))} cm` : `±${m.toFixed(1)} m`;
}

/** Distance in centimetres below 10 m, then metres / km. */
export function fmtCm(cm: number | null | undefined): string {
  if (cm == null || !isFinite(cm)) return '—';
  if (cm < 1000) return `${Math.round(cm)} cm`;
  return fmtMeters(cm / 100);
}

export function fmtDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s2 = sec % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${s2}s` : `${s2}s`;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** Compass direction from a to b, e.g. "NE". */
export function directionTo(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): string {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b.longitude - a.longitude)) * Math.cos(toRad(b.latitude));
  const x =
    Math.cos(toRad(a.latitude)) * Math.sin(toRad(b.latitude)) -
    Math.sin(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.cos(toRad(b.longitude - a.longitude));
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return COMPASS[Math.round(deg / 45) % 8];
}

export function fmtDateTime(d: string | null | undefined): string {
  if (!d) return '—';
  const date = new Date(d);
  return isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

export const s = StyleSheet.create({
  btn: {
    backgroundColor: colors.panel,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnSmall: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8 },
  btn_default: {},
  btn_primary: { backgroundColor: colors.primary, borderColor: colors.accent },
  btn_danger: { borderColor: '#7F1D1D' },
  btn_ghost: { backgroundColor: 'transparent' },
  btn_active: { backgroundColor: '#0C4A6E', borderColor: colors.accent },
  btnDisabled: { opacity: 0.5 },
  btnText: { color: colors.text, fontWeight: '700', fontSize: 14 },
  btnTextSmall: { fontSize: 12 },
  field: { gap: 4 },
  label: { color: colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase' },
  input: {
    backgroundColor: colors.bg,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    color: colors.text,
    paddingVertical: 9,
    paddingHorizontal: 12,
    fontSize: 15,
  },
  error: { backgroundColor: '#450A0A', borderColor: '#DC2626', borderWidth: 1, borderRadius: 8, padding: 10 },
  errorText: { color: '#FCA5A5', fontSize: 13 },
  chip: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
  chipText: { fontSize: 11, fontWeight: '800' },
  typeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  typeOption: {
    width: '31%',
    backgroundColor: colors.bg,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: 'center',
  },
  typeOptionSelected: { borderColor: colors.accent, backgroundColor: '#0C4A6E' },
  typeEmoji: { fontSize: 24 },
  typeLabel: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  tabBar: { backgroundColor: colors.panel, borderBottomColor: colors.border, borderBottomWidth: 1 },
  tabBarInner: { flexDirection: 'row', gap: 4, paddingHorizontal: 10, paddingVertical: 6 },
  tab: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 9 },
  tabActive: { backgroundColor: colors.primary },
  tabText: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  tabTextActive: { color: '#fff' },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  checkBox: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkBoxOn: { backgroundColor: colors.primary, borderColor: colors.accent },
  checkMark: { color: '#fff', fontSize: 12, fontWeight: '800', lineHeight: 14 },
  checkLabel: { color: '#CBD5E1', fontSize: 13, flex: 1 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: 'flex-start',
  },
  pillDot: { width: 8, height: 8, borderRadius: 4 },
  pillText: { fontSize: 12, fontWeight: '700' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: colors.panel,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { color: colors.text, fontSize: 16, fontWeight: '800' },
  card: { backgroundColor: colors.panel, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 12, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  emojiBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emoji: { fontSize: 26 },
  title: { color: colors.text, fontWeight: '800', fontSize: 15 },
  sub: { color: colors.muted, fontSize: 12 },
  h2: { color: colors.text, fontWeight: '800', fontSize: 16, marginTop: 6 },
  empty: { borderColor: colors.border, borderWidth: 1, borderStyle: 'dashed', borderRadius: 12, padding: 20 },
  emptyText: { color: colors.dim, textAlign: 'center' },
});
