// Where the server lives.
//   npm run dev     -> the Rust server on port 3000 of the same machine (change with VITE_API_URL / VITE_WS_URL)
//   built and served by the Rust server itself -> the same address as the page
const dev = import.meta.env.DEV;
const host = window.location.hostname;

export const API_URL = import.meta.env.VITE_API_URL ?? (dev ? `http://${host}:3000` : '');

export const WS_URL =
  import.meta.env.VITE_WS_URL ||
  (dev
    ? `ws://${host}:3000/ws`
    : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`);
