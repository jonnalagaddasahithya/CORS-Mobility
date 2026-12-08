import React, { useEffect, useRef } from 'react';
import { View, StyleSheet } from 'react-native';
import WebView from 'react-native-webview';
import { CorrectedPosition, RouteCoordinate } from '../types';

interface LeafletMapViewProps {
  route: RouteCoordinate[];
  position: CorrectedPosition | null;
  startPosition?: CorrectedPosition | null;
  trail: CorrectedPosition[];
}

function buildInitialHtml(): string {
  return `
<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>
  html, body, #map { height: 100%; margin: 0; padding: 0; background: #1a1a1a; }
</style>
</head>
<body>
<div id="map"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
  var map = L.map('map', { zoomControl: false, maxZoom: 22 });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 22,
    maxNativeZoom: 19,
    attribution: '&copy; OpenStreetMap contributors'
  }).addTo(map);

  var routeLine = L.polyline([], { color: '#378ADD', weight: 4 }).addTo(map);
  var trailLine = L.polyline([], { color: '#FF2D55', weight: 5, opacity: 0.9 }).addTo(map);
  var startMarker = null;
  var marker = null;
  var hasCentered = false;

  var accuracyCircle = null;
  var lastLat = null, lastLng = null;

  window.updatePosition = function (lat, lng, accuracyM, motion) {
    if (!startMarker) {
      startMarker = L.circleMarker([lat, lng], {
        radius: 6, color: '#007AFF', fillColor: '#007AFF', fillOpacity: 1
      }).addTo(map).bindPopup('Start Location');
    }
    var color = motion === 'stationary' ? '#F59E0B' : '#1D9E75';
    if (marker) {
      marker.setLatLng([lat, lng]);
      marker.setStyle({ color: color, fillColor: color });
    } else {
      marker = L.circleMarker([lat, lng], {
        radius: 8, color: color, fillColor: color, fillOpacity: 1
      }).addTo(map);
    }
    if (accuracyCircle) {
      accuracyCircle.setLatLng([lat, lng]);
      accuracyCircle.setRadius(accuracyM);
    } else {
      accuracyCircle = L.circle([lat, lng], {
        radius: accuracyM, color: '#38BDF8', weight: 1, fillOpacity: 0.12, interactive: false
      }).addTo(map);
    }
    var accText = accuracyM >= 1 ? accuracyM.toFixed(2) + ' m' : (accuracyM * 100).toFixed(1) + ' cm';
    marker.bindPopup('Current Location (± ' + accText + ', ' + motion + ')');

    if (!hasCentered) {
      // over-zoom past native tiles so cm/dm-level movement is visible with RTK
      map.setView([lat, lng], accuracyM < 0.5 ? 21 : 19);
      hasCentered = true;
    } else if (lat !== lastLat || lng !== lastLng) {
      map.panTo([lat, lng], { animate: true });
    }
    lastLat = lat; lastLng = lng;
  };

  window.setStart = function (lat, lng) {
    if (startMarker) startMarker.setLatLng([lat, lng]);
  };

  window.updateRoute = function (routeJson) {
    var coords = JSON.parse(routeJson);
    routeLine.setLatLngs(coords);
  };

  window.updateTrail = function (coordsJson) {
    var coords = JSON.parse(coordsJson);
    trailLine.setLatLngs(coords);
  };

  true;
</script>
</body>
</html>
  `;
}

// Static HTML string created once to prevent WebView reload blinking
// react-native-webview's class typings do not match React 19's JSX types; use it untyped here.
const WebViewAny = WebView as unknown as React.ComponentType<any>;

const STATIC_HTML = buildInitialHtml();
const WEBVIEW_SOURCE = { html: STATIC_HTML, baseUrl: 'https://localhost' };

export default function LeafletMapView({
  route,
  position,
  startPosition,
  trail,
}: LeafletMapViewProps) {
  const webViewRef = useRef<any>(null);

  useEffect(() => {
    if (!position) return;
    webViewRef.current?.injectJavaScript(
      `window.updatePosition(${position.latitude}, ${position.longitude}, ${position.accuracyMeters}, '${position.motion}'); true;`
    );
  }, [position]);

  useEffect(() => {
    if (!startPosition) return;
    webViewRef.current?.injectJavaScript(
      `window.setStart(${startPosition.latitude}, ${startPosition.longitude}); true;`
    );
  }, [startPosition]);

  useEffect(() => {
    if (trail.length < 1) return;
    const coords = trail.map((p) => [p.latitude, p.longitude]);
    webViewRef.current?.injectJavaScript(
      `window.updateTrail(${JSON.stringify(JSON.stringify(coords))}); true;`
    );
  }, [trail]);

  useEffect(() => {
    if (route.length === 0) return;
    const coords = route.map((p) => [p.latitude, p.longitude]);
    webViewRef.current?.injectJavaScript(
      `window.updateRoute(${JSON.stringify(JSON.stringify(coords))}); true;`
    );
  }, [route]);

  return (
    <View style={styles.container}>
      <WebViewAny
        ref={webViewRef}
        originWhitelist={['*']}
        source={WEBVIEW_SOURCE}
        style={styles.webview}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  webview: { flex: 1 },
});