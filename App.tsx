// App root: restores the saved login, then routes by role. While logged in and open, the app
// live-tracks the phone (useLiveTracking) so the admin web map shows every user moving.
//   not logged in -> Login / Register
//   admin         -> Admin dashboard (full access: all vehicles, users, trips, stats)
//   user          -> Find the nearest available vehicle, take it, own vehicles, rides
//   riding        -> Live ride screen (resumed automatically after an app restart)
//   tracking      -> Tracker screen streaming one vehicle's position
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import AuthScreen from './src/screens/AuthScreen';
import AdminDashboardScreen from './src/screens/AdminDashboardScreen';
import UserHomeScreen from './src/screens/UserHomeScreen';
import MapScreen from './src/screens/MapScreen';
import RideScreen from './src/screens/RideScreen';
import { createApi, setUnauthorizedHandler } from './src/services/api';
import { clearSession, loadSession, saveSession } from './src/services/SessionStore';
import { Ride, Session, Vehicle } from './src/types/fleet';
import { colors } from './src/components/ui';
import LiveTrackingBar from './src/components/LiveTrackingBar';
import { useLiveTracking } from './src/hooks/useLiveTracking';

export default function App(): React.JSX.Element {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [tracking, setTracking] = useState<Vehicle | null>(null);
  const [ride, setRide] = useState<Ride | null>(null);

  useEffect(() => {
    loadSession()
      .then(setSession)
      .finally(() => setLoading(false));
  }, []);

  const logout = useCallback(() => {
    setTracking(null);
    setRide(null);
    setSession(null);
    clearSession();
  }, []);

  // Any 401 from the server (expired token, disabled or deleted account) logs the user out.
  useEffect(() => {
    setUnauthorizedHandler(logout);
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  const onLoggedIn = useCallback((s: Session) => {
    setSession(s);
    saveSession(s);
  }, []);

  const api = useMemo(() => (session ? createApi(session) : null), [session]);

  // While logged in and the app is open, the phone's live position goes to the server.
  const live = useLiveTracking(api);

  // Keep the stored user (role, name) in sync with the server on start.
  useEffect(() => {
    if (!api || !session) return;
    api
      .me()
      .then((r) => {
        if (r.user.role !== session.user.role || r.user.name !== session.user.name) {
          const next = { ...session, user: r.user };
          setSession(next);
          saveSession(next);
        }
        // A ride left open (app closed, phone restarted) is resumed straight away.
        if (r.currentRide) setRide(r.currentRide);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  let content: React.ReactNode;
  if (loading) {
    content = (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    );
  } else if (!session || !api) {
    content = <AuthScreen onLoggedIn={onLoggedIn} />;
  } else if (ride) {
    content = <RideScreen key={ride.tripId} ride={ride} api={api} onDone={() => setRide(null)} />;
  } else if (tracking) {
    content = <MapScreen vehicle={tracking} api={api} onBack={() => setTracking(null)} />;
  } else if (session.user.role === 'admin') {
    content = <AdminDashboardScreen session={session} api={api} onLogout={logout} onTrack={setTracking} />;
  } else {
    content = (
      <UserHomeScreen session={session} api={api} onLogout={logout} onRide={setRide} />
    );
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        {session && api && <LiveTrackingBar live={live} />}
        {content}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
