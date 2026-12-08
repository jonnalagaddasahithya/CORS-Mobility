// NtripClientService.ts
//
// NTRIP v1/v2 client for a CORS caster (Survey of India CORS, state CORS networks,
// RTK2go, commercial VRS…). Streams RTCM 3.x corrections and periodically uploads the
// rover's GGA, which VRS / nearest-base mountpoints require before they send data.
// Reconnects automatically.

import TcpSocket from 'react-native-tcp-socket';
import { Buffer } from 'buffer';
import { NtripConfig, Unsubscribe } from '../types';

export type NtripStatus = 'connecting' | 'streaming' | 'error' | 'closed';

export interface NtripHandle {
  stop: Unsubscribe;
  /** Latest rover GGA; sent to the caster every 10 s. */
  setGGA: (gga: string) => void;
}

export function startNtripCorsStream(
  config: NtripConfig,
  onRtcmBytes: (data: Uint8Array) => void,
  onStatus: (status: NtripStatus, detail?: string) => void,
): NtripHandle {
  const { host, port, mountpoint, username, password } = config;
  let latestGGA = '';
  let stopped = false;
  let client: ReturnType<typeof TcpSocket.createConnection> | null = null;
  let ggaTimer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const sendGGA = () => {
    if (client && latestGGA) {
      try {
        client.write(latestGGA + '\r\n');
      } catch {}
    }
  };

  const scheduleReconnect = (delay = 5000) => {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    if (stopped) return;
    onStatus('connecting');
    let headerParsed = false;
    let headerBuf = Buffer.alloc(0);

    const sock = TcpSocket.createConnection({ host, port: port || 2101 }, () => {
      let req = `GET /${mountpoint} HTTP/1.0\r\n`;
      req += `Host: ${host}\r\n`;
      req += 'Ntrip-Version: Ntrip/2.0\r\n';
      req += 'User-Agent: NTRIP CorsMobilityApp/2.0\r\n';
      req += 'Accept: */*\r\nConnection: close\r\n';
      if (username) {
        req += `Authorization: Basic ${Buffer.from(`${username}:${password ?? ''}`).toString('base64')}\r\n`;
      }
      // Many v1 casters accept a GGA right after the request header.
      if (latestGGA) req += `\r\n${latestGGA}\r\n`;
      else req += '\r\n';
      sock.write(req);
    });
    client = sock;

    sock.on('data', (data: string | Uint8Array) => {
      const chunk = typeof data === 'string' ? Buffer.from(data, 'latin1') : Buffer.from(data);
      if (headerParsed) {
        onRtcmBytes(new Uint8Array(chunk));
        return;
      }
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const text = headerBuf.toString('latin1');
      const firstLine = text.split('\r\n')[0] ?? '';

      if (/^(ICY|HTTP\/1\.[01]) 200/.test(firstLine)) {
        headerParsed = true;
        onStatus('streaming', `${host}/${mountpoint}`);
        sendGGA();
        if (ggaTimer) clearInterval(ggaTimer);
        ggaTimer = setInterval(sendGGA, 10000);
        // ICY responses have no blank line; HTTP ones end with \r\n\r\n.
        let bodyStart = text.indexOf('\r\n\r\n');
        bodyStart = bodyStart >= 0 ? bodyStart + 4 : firstLine.length + 2;
        if (bodyStart < headerBuf.length) {
          // NB: NTRIP v2 servers may use chunked transfer-encoding; most CORS casters
          // fall back to v1 (ICY 200 OK) which is raw RTCM.
          onRtcmBytes(new Uint8Array(headerBuf.subarray(bodyStart)));
        }
      } else if (/ 401/.test(firstLine)) {
        onStatus('error', 'CORS login failed — check username/password');
        stopped = true;
        sock.destroy();
      } else if (/SOURCETABLE 200|404/.test(firstLine)) {
        onStatus('error', `Mountpoint "${mountpoint}" not found on caster`);
        stopped = true;
        sock.destroy();
      } else if (headerBuf.length > 8192) {
        onStatus('error', `Unexpected caster reply: ${firstLine.slice(0, 60)}`);
        sock.destroy();
      }
    });

    sock.on('error', (err: Error) => {
      onStatus('error', `CORS network error: ${err.message}`);
    });

    sock.on('close', () => {
      if (ggaTimer) clearInterval(ggaTimer);
      ggaTimer = null;
      client = null;
      if (!stopped) {
        onStatus('connecting', 'reconnecting…');
        scheduleReconnect();
      } else {
        onStatus('closed');
      }
    });
  };

  connect();

  return {
    setGGA: (gga) => {
      latestGGA = gga;
    },
    stop: () => {
      stopped = true;
      if (ggaTimer) clearInterval(ggaTimer);
      if (retryTimer) clearTimeout(retryTimer);
      try {
        client?.destroy();
      } catch {}
      client = null;
    },
  };
}
