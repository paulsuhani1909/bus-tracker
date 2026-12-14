import { useEffect, useState } from 'react';
import { applyMessage, pruneStale } from './busState.js';

// Override with VITE_WS_URL when the server is not on this machine.
const WS_URL = import.meta.env.VITE_WS_URL || `ws://${window.location.hostname}:3000/ws`;

/** Live buses from the server, plus connection status and the current time (ticks every second). */
export function useBuses() {
  const [buses, setBuses] = useState({});
  const [status, setStatus] = useState('connecting');
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let ws;
    let retry;
    let closed = false;

    const connect = () => {
      ws = new WebSocket(WS_URL);
      ws.onopen = () => setStatus('live');
      ws.onmessage = (e) => {
        let msg;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        setBuses((prev) => applyMessage(prev, msg, Date.now()));
      };
      ws.onclose = () => {
        if (closed) return;
        setStatus('reconnecting');
        retry = setTimeout(connect, 2000);
      };
      ws.onerror = () => ws.close();
    };
    connect();

    const tick = setInterval(() => {
      const t = Date.now();
      setNow(t);
      setBuses((prev) => pruneStale(prev, t));
    }, 1000);

    return () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(tick);
      ws.close();
    };
  }, []);

  return { buses, status, now };
}
