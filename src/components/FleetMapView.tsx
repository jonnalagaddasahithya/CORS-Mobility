// Leaflet map (in a WebView) showing many vehicles as emoji markers, plus optional
// start / end points, a search radius and a trip trail. Taps are reported for point picking.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import WebView from 'react-native-webview';
import { LatLng } from '../types/fleet';

export interface MapVehicle {
  id: string;
  emoji: string;
  status: 'moving' | 'idle' | 'offline';
  latitude: number;
  longitude: number;
  title: string;
  subtitle?: string;
  mine?: boolean;
}

interface Props {
  vehicles: MapVehicle[];
  start?: LatLng | null;
  end?: LatLng | null;
  radiusMeters?: number | null;
  trail?: LatLng[];
  /** The user's own position: drawn as a centred blue dot with its accuracy circle. */
  me?: (LatLng & { accuracyMeters?: number | null }) | null;
  /** Change this value to re-fit the map to everything on it. */
  fitKey?: string | number;
  /** Center here (e.g. a vehicle the user tapped in a list). */
  focus?: (LatLng & { key: number }) | null;
  onMapPress?: (point: LatLng) => void;
  onVehiclePress?: (id: string) => void;
}

// react-native-webview's class typings do not match React 19's JSX types; use it untyped here.
const WebViewAny = WebView as unknown as React.ComponentType<any>;

const HTML = `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>
html,body,#map{height:100%;margin:0;padding:0;background:#0F172A}
.ev{background:none;border:none}
.pin{width:36px;height:36px;border-radius:50%;background:#0F172A;border:3px solid #64748B;display:flex;align-items:center;justify-content:center;font-size:20px;box-shadow:0 3px 8px rgba(0,0,0,.5);position:relative}
.pin.moving{border-color:#10B981}.pin.idle{border-color:#F59E0B}.pin.offline{border-color:#EF4444;opacity:.75}
.pin.mine:after{content:'\\2B50';position:absolute;top:-8px;right:-8px;font-size:12px}
.pt{font-size:28px;line-height:1}
.leaflet-popup-content{font:13px -apple-system,Roboto,sans-serif}
</style></head><body><div id="map"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
var map=L.map('map',{zoomControl:false}).setView([13.7172,79.5913],15);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:20,maxNativeZoom:19,attribution:'&copy; OpenStreetMap'}).addTo(map);
var vLayer=L.layerGroup().addTo(map), pLayer=L.layerGroup().addTo(map), tLayer=L.layerGroup().addTo(map);
var markers={};
function send(o){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify(o));}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
map.on('click',function(e){send({type:'press',latitude:e.latlng.lat,longitude:e.latlng.lng});});
function icon(v){return L.divIcon({className:'ev',html:'<div class="pin '+v.status+(v.mine?' mine':'')+'">'+v.emoji+'</div>',iconSize:[36,36],iconAnchor:[18,18],popupAnchor:[0,-16]});}
// Anchor each emoji at the pixel that marks the exact spot: the centre of a round dot,
// the foot of the flag pole. A wrong anchor shifts the drawn point by metres at street zoom.
function ptIcon(e){var a=e==='\\uD83C\\uDFC1'?[5,28]:[15,15];return L.divIcon({className:'ev',html:'<div class="pt" style="width:30px;height:30px;display:flex;align-items:center;justify-content:center">'+e+'</div>',iconSize:[30,30],iconAnchor:a});}
var meLayer=L.layerGroup().addTo(map);
// The user's own position: a dot centred exactly on the coordinates, with the accuracy circle.
window.setMe=function(json){var p=JSON.parse(json);meLayer.clearLayers();if(!p)return;
 var ll=[p.latitude,p.longitude];
 if(p.accuracy>0){L.circle(ll,{radius:p.accuracy,color:'#38BDF8',weight:1,fillOpacity:.12,interactive:false}).addTo(meLayer);}
 L.circleMarker(ll,{radius:8,color:'#FFFFFF',weight:3,fillColor:'#2563EB',fillOpacity:1}).bindPopup('You').addTo(meLayer);};
window.setVehicles=function(json){var list=JSON.parse(json),seen={};
 list.forEach(function(v){seen[v.id]=1;var html='<b>'+v.emoji+' '+esc(v.title)+'</b>'+(v.subtitle?'<br>'+esc(v.subtitle):'');
  var m=markers[v.id];
  if(!m){m=L.marker([v.latitude,v.longitude],{icon:icon(v)}).bindPopup(html).addTo(vLayer);
   (function(id){m.on('click',function(){send({type:'vehicle',id:id});});})(v.id);markers[v.id]=m;}
  else{m.setLatLng([v.latitude,v.longitude]);m.setIcon(icon(v));m.setPopupContent(html);}});
 Object.keys(markers).forEach(function(id){if(!seen[id]){vLayer.removeLayer(markers[id]);delete markers[id];}});};
window.setPoints=function(json){var p=JSON.parse(json);pLayer.clearLayers();
 if(p.start){L.marker([p.start.latitude,p.start.longitude],{icon:ptIcon('\\uD83D\\uDFE2'),zIndexOffset:900}).bindPopup('Start point').addTo(pLayer);
  if(p.radius){L.circle([p.start.latitude,p.start.longitude],{radius:p.radius,color:'#38BDF8',weight:1,fillOpacity:.06,interactive:false}).addTo(pLayer);}}
 if(p.end){L.marker([p.end.latitude,p.end.longitude],{icon:ptIcon('\\uD83C\\uDFC1'),zIndexOffset:900}).bindPopup('End point').addTo(pLayer);}
 if(p.start&&p.end){L.polyline([[p.start.latitude,p.start.longitude],[p.end.latitude,p.end.longitude]],{color:'#A78BFA',weight:4,dashArray:'8,8'}).addTo(pLayer);}};
window.setTrail=function(json){var t=JSON.parse(json);tLayer.clearLayers();
 if(t.length>1){L.polyline(t.map(function(p){return[p.latitude,p.longitude];}),{color:'#FF2D55',weight:5,opacity:.9}).addTo(tLayer);}};
window.fitAll=function(){var b=L.latLngBounds([]);
 vLayer.eachLayer(function(l){b.extend(l.getLatLng());});
 pLayer.eachLayer(function(l){if(l.getLatLng)b.extend(l.getLatLng());});
 tLayer.eachLayer(function(l){if(l.getBounds)b.extend(l.getBounds());});
 meLayer.eachLayer(function(l){if(l.getLatLng)b.extend(l.getLatLng());});
 if(b.isValid()){map.fitBounds(b,{padding:[40,40],maxZoom:18});}};
window.focusOn=function(lat,lng){map.setView([lat,lng],18);};
send({type:'ready'});
true;
</script></body></html>`;

const SOURCE = { html: HTML, baseUrl: 'https://localhost' };

export default function FleetMapView({
  vehicles,
  start = null,
  end = null,
  radiusMeters = null,
  trail = [],
  me = null,
  fitKey,
  focus = null,
  onMapPress,
  onVehiclePress,
}: Props) {
  const ref = useRef<any>(null);
  const [ready, setReady] = useState(false);

  const inject = useCallback((js: string) => {
    ref.current?.injectJavaScript(`${js}; true;`);
  }, []);

  useEffect(() => {
    if (ready) inject(`window.setVehicles(${JSON.stringify(JSON.stringify(vehicles))})`);
  }, [ready, vehicles, inject]);

  useEffect(() => {
    if (ready) inject(`window.setPoints(${JSON.stringify(JSON.stringify({ start, end, radius: radiusMeters }))})`);
  }, [ready, start, end, radiusMeters, inject]);

  useEffect(() => {
    if (ready) inject(`window.setTrail(${JSON.stringify(JSON.stringify(trail))})`);
  }, [ready, trail, inject]);

  const meLat = me?.latitude;
  const meLng = me?.longitude;
  const meAcc = me?.accuracyMeters ?? 0;
  useEffect(() => {
    if (!ready) return;
    const p = meLat != null && meLng != null ? { latitude: meLat, longitude: meLng, accuracy: meAcc } : null;
    inject(`window.setMe(${JSON.stringify(JSON.stringify(p))})`);
  }, [ready, meLat, meLng, meAcc, inject]);

  useEffect(() => {
    if (ready) inject('window.fitAll()');
  }, [ready, fitKey, inject]);

  useEffect(() => {
    if (ready && focus) inject(`window.focusOn(${focus.latitude}, ${focus.longitude})`);
  }, [ready, focus, inject]);

  const onMessage = useCallback(
    (e: { nativeEvent: { data: string } }) => {
      let msg: any;
      try {
        msg = JSON.parse(e.nativeEvent.data);
      } catch {
        return;
      }
      if (msg.type === 'ready') setReady(true);
      else if (msg.type === 'press') onMapPress?.({ latitude: msg.latitude, longitude: msg.longitude });
      else if (msg.type === 'vehicle') onVehiclePress?.(msg.id);
    },
    [onMapPress, onVehiclePress],
  );

  return (
    <View style={styles.container}>
      <WebViewAny
        ref={ref}
        originWhitelist={['*']}
        source={SOURCE}
        style={styles.webview}
        onMessage={onMessage}
        javaScriptEnabled
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  webview: { flex: 1, backgroundColor: '#0F172A' },
});
