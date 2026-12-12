// Reaching Chrome on this same phone from Termux.
//
// Chrome on Android opens a DevTools socket that only adb can reach. With
// Developer options > Wireless debugging on (paired once with "kb tesco"),
// Termux's own adb connects to the phone itself, forwards that socket to
// 127.0.0.1:9222, and Basil can drive Chrome like a person would.

import { execFile } from 'node:child_process';
import { createConnection } from 'node:net';

const run = (args, timeout = 15_000) =>
  new Promise((resolve) => {
    execFile('adb', args, { timeout }, (err, stdout = '', stderr = '') => resolve({ ok: !err, out: `${stdout}${stderr}`, err }));
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function devtoolsUp(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

function portOpen(port, timeout = 300) {
  return new Promise((resolve) => {
    const s = createConnection({ host: '127.0.0.1', port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/** The adb serial of this phone, connecting over wireless debugging if needed. */
async function connectSelf(log) {
  const listed = async () => {
    const { out } = await run(['devices']);
    return out.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === 'device').map((p) => p[0]);
  };
  let devs = await listed();
  if (devs.length) return devs.find((d) => /^(localhost|127\.0\.0\.1):/.test(d)) || devs[0];

  // Wireless debugging uses a new random port each time it is switched on.
  const { out } = await run(['mdns', 'services'], 8000);
  const found = [...out.matchAll(/_adb-tls-connect\._tcp\.?\s+([\d.]+:\d+)/g)].map((m) => m[1].replace(/^[\d.]+:/, '127.0.0.1:'));
  for (const addr of found) {
    await run(['connect', addr]);
    devs = await listed();
    if (devs.length) return devs[0];
  }
  log('Looking for the wireless debugging port...');
  for (let start = 30000; start < 50000; start += 500) {
    const ports = Array.from({ length: 500 }, (_, i) => start + i);
    const open = (await Promise.all(ports.map(async (p) => ((await portOpen(p)) ? p : 0)))).filter(Boolean);
    for (const p of open) {
      const r = await run(['connect', `127.0.0.1:${p}`], 5000);
      if (/connected to/i.test(r.out) && !/failed|unable/i.test(r.out)) {
        devs = await listed();
        if (devs.length) return devs[0];
      }
    }
  }
  return null;
}

/**
 * Make sure Chrome's DevTools are on 127.0.0.1:port. Resolves true, or throws
 * an Error whose message says what a person needs to do.
 */
export async function ensureChrome({ port = 9222, log = () => {} } = {}) {
  if (await devtoolsUp(port)) return true;
  const which = await run(['version']);
  if (!which.ok) throw new Error('adb is missing. On the phone run: kb tesco');
  const serial = await connectSelf(log);
  if (!serial) throw new Error('wireless debugging is off or not paired. On the phone run: kb tesco');
  // Open Chrome (it may have been closed), then forward its DevTools socket.
  await run(['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', 'about:blank', 'com.android.chrome']);
  for (let i = 0; i < 10; i++) {
    await run(['-s', serial, 'forward', `tcp:${port}`, 'localabstract:chrome_devtools_remote']);
    if (await devtoolsUp(port)) return true;
    await sleep(1500);
  }
  throw new Error("Chrome didn't open its debugging connection. Check USB debugging is still on in Developer options, then run: kb tesco");
}
