import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { PrecisionSettings } from '../services/SettingsStore';
import { RawLogStatus, getRawLogStatus, startRawLog, stopRawLog } from '../services/PhoneGnssService';

interface Props {
  settings: PrecisionSettings;
  ntripStatus: string;
  ntripDetail?: string;
  receiverStatus: string;
  receiverDetail?: string;
  correctionBytes: number;
  onSave: (s: PrecisionSettings) => void;
  onClose: () => void;
}

export default function CorsSettingsPanel(props: Props) {
  const [draft, setDraft] = useState<PrecisionSettings>(props.settings);
  const n = draft.ntrip;
  const r = draft.receiver;
  const setN = (patch: Partial<typeof n>) => setDraft({ ...draft, ntrip: { ...n, ...patch } });
  const setR = (patch: Partial<typeof r>) => setDraft({ ...draft, receiver: { ...r, ...patch } });

  const corsWithoutReceiver = draft.corsEnabled && !draft.receiverEnabled;

  return (
    <View style={styles.card}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>CORS corrections (NTRIP)</Text>
        <Row label="Enable CORS stream">
          <Switch value={draft.corsEnabled} onValueChange={(v) => setDraft({ ...draft, corsEnabled: v })} />
        </Row>
        <Field label="Caster host" value={n.host} onChange={(v) => setN({ host: v.trim() })} placeholder="e.g. cors.example.gov.in" />
        <Field label="Port" value={String(n.port || '')} onChange={(v) => setN({ port: parseInt(v, 10) || 2101 })} keyboardType="numeric" />
        <Field label="Mountpoint" value={n.mountpoint} onChange={(v) => setN({ mountpoint: v.trim() })} placeholder="nearest base / VRS mountpoint" />
        <Field label="Username" value={n.username ?? ''} onChange={(v) => setN({ username: v })} />
        <Field label="Password" value={n.password ?? ''} onChange={(v) => setN({ password: v })} secure />
        <Text style={styles.status}>
          Status: {props.ntripStatus}
          {props.ntripDetail ? ` — ${props.ntripDetail}` : ''}
          {props.correctionBytes > 0 ? ` · ${(props.correctionBytes / 1024).toFixed(1)} KB RTCM` : ''}
        </Text>

        <Text style={[styles.title, styles.section]}>RTK receiver (Bluetooth LE)</Text>
        <Row label="Use RTK receiver">
          <Switch value={draft.receiverEnabled} onValueChange={(v) => setDraft({ ...draft, receiverEnabled: v })} />
        </Row>
        <Field label="Device name (prefix)" value={r.deviceName} onChange={(v) => setR({ deviceName: v })} />
        <Field label="Service UUID" value={r.serviceUUID} onChange={(v) => setR({ serviceUUID: v.trim() })} />
        <Field label="NMEA notify char." value={r.rxCharacteristicUUID} onChange={(v) => setR({ rxCharacteristicUUID: v.trim() })} />
        <Field label="RTCM write char." value={r.txCharacteristicUUID} onChange={(v) => setR({ txCharacteristicUUID: v.trim() })} />
        <Text style={styles.status}>
          Status: {props.receiverStatus}
          {props.receiverDetail ? ` — ${props.receiverDetail}` : ''}
        </Text>

        {corsWithoutReceiver && (
          <Text style={styles.warn}>
            Phone GNSS chips cannot apply RTCM corrections themselves. Without an RTK receiver the live position is
            still the phone's own fix; use the recorder below to save a walk with the CORS stream so it can be
            processed against the corrections.
          </Text>
        )}

        <RawRecorderSection corsStreaming={props.ntripStatus === 'streaming'} />
        <Text style={styles.hint}>
          Enable GGA + GST output (1 Hz or faster) on the receiver so the app gets real accuracy estimates.
        </Text>

        <View style={styles.buttons}>
          <TouchableOpacity style={[styles.btn, styles.cancel]} onPress={props.onClose}>
            <Text style={styles.btnText}>Close</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.btn, styles.save]} onPress={() => props.onSave(draft)}>
            <Text style={styles.btnText}>Save & Connect</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  );
}

/**
 * Raw GNSS recorder: saves every satellite measurement (GnssLogger format) and, while the CORS stream
 * is connected, the RTCM corrections next to it, for post-processing a test walk on a laptop.
 */
function RawRecorderSection({ corsStreaming }: { corsStreaming: boolean }) {
  const [st, setSt] = useState<RawLogStatus | null>(null);
  const [last, setLast] = useState<RawLogStatus | null>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const poll = () => getRawLogStatus().then((s) => alive && setSt(s)).catch(() => {});
    poll();
    const t = setInterval(poll, 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const toggle = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (st?.recording) {
        setLast(await stopRawLog());
        setSt(null);
      } else {
        setLast(null);
        setSt(await startRawLog(note));
      }
    } catch (e: any) {
      setErr(e?.message || 'Recorder failed');
    } finally {
      setBusy(false);
    }
  };

  const rec = st?.recording ? st : null;
  const shown = rec || last;
  const mins = shown ? `${Math.floor(shown.durationSec / 60)}:${String(Math.floor(shown.durationSec % 60)).padStart(2, '0')}` : '';
  return (
    <View>
      <Text style={[styles.title, styles.section]}>Raw GNSS recorder (CORS test)</Text>
      <Text style={styles.hint}>
        Walk a road you know with the CORS stream connected. The walk and the corrections are saved on the phone for
        processing on a laptop.
      </Text>
      {!rec && <Field label="Note (e.g. walking left side of road, towards temple)" value={note} onChange={setNote} />}
      <TouchableOpacity
        style={[styles.btn, rec ? styles.recStop : styles.recStart, { marginTop: 6, alignSelf: 'flex-start' }]}
        onPress={toggle}
        disabled={busy}
      >
        <Text style={styles.btnText}>{rec ? '⏹ Stop recording' : '⏺ Start recording'}</Text>
      </TouchableOpacity>
      {shown && (
        <Text style={styles.status}>
          {rec ? '🔴 Recording' : '✅ Saved'} · {mins} · {shown.epochs} epochs · {(shown.fileBytes / 1024).toFixed(0)} KB
          {'\n'}Carrier phase: {shown.lastEpochWithPhase}/{shown.lastEpochSignals} signals now ·{' '}
          {Math.round(shown.phaseShare * 100)}% overall
          {'\n'}CORS corrections: {shown.rtcmBytes > 0 ? `${(shown.rtcmBytes / 1024).toFixed(1)} KB saved` : corsStreaming ? 'waiting…' : 'not connected (enable the CORS stream above)'}
          {!rec ? `\nFile: ${shown.path.split('/').pop()}` : ''}
        </Text>
      )}
      {err && <Text style={styles.warn}>{err}</Text>}
    </View>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

function Field(p: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  secure?: boolean;
  keyboardType?: 'numeric' | 'default';
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{p.label}</Text>
      <TextInput
        style={styles.input}
        value={p.value}
        onChangeText={p.onChange}
        placeholder={p.placeholder}
        placeholderTextColor="#475569"
        secureTextEntry={p.secure}
        keyboardType={p.keyboardType ?? 'default'}
        autoCapitalize="none"
        autoCorrect={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    position: 'absolute',
    top: 70,
    bottom: 70,
    left: 12,
    right: 12,
    backgroundColor: '#0F172A',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#38BDF8',
    padding: 14,
    zIndex: 20,
  },
  title: { color: '#F8FAFC', fontSize: 14, fontWeight: '800', marginBottom: 6 },
  section: { marginTop: 14 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  field: { marginBottom: 6 },
  label: { color: '#94A3B8', fontSize: 11, fontWeight: '600', marginBottom: 2 },
  input: {
    backgroundColor: '#1E293B',
    color: '#E2E8F0',
    fontSize: 13,
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#334155',
  },
  status: { color: '#38BDF8', fontSize: 11, marginTop: 4 },
  warn: { color: '#FBBF24', fontSize: 11, marginTop: 12, lineHeight: 15 },
  hint: { color: '#64748B', fontSize: 10, marginTop: 8 },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 14 },
  btn: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8 },
  cancel: { backgroundColor: '#1E293B' },
  save: { backgroundColor: '#0284C7' },
  recStart: { backgroundColor: '#B91C1C' },
  recStop: { backgroundColor: '#334155' },
  btnText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
});
