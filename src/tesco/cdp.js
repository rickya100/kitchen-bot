// A very small Chrome DevTools Protocol client (no packages needed: Node 22+
// has fetch and WebSocket built in). Opens one tab, runs scripts in it, closes it.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Tab {
  static async open(port = 9222) {
    if (typeof WebSocket === 'undefined') throw new Error('this Node.js has no WebSocket; update it with: pkg upgrade nodejs-lts');
    const base = `http://127.0.0.1:${port}`;
    let res = await fetch(`${base}/json/new?about:blank`, { method: 'PUT' });
    if (!res.ok) res = await fetch(`${base}/json/new?about:blank`); // older Chrome
    if (!res.ok) throw new Error(`Chrome would not open a tab (HTTP ${res.status})`);
    const target = await res.json();
    const tab = new Tab(base, target.id, `ws://127.0.0.1:${port}/devtools/page/${target.id}`);
    await tab.connect();
    return tab;
  }

  constructor(base, id, wsUrl) {
    this.base = base;
    this.id = id;
    this.wsUrl = wsUrl;
    this.seq = 0;
    this.waiting = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('could not connect to the Chrome tab'));
      ws.onclose = () => { for (const w of this.waiting.values()) w.reject(new Error('Chrome closed the tab')); this.waiting.clear(); };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
        const w = msg.id && this.waiting.get(msg.id);
        if (!w) return;
        this.waiting.delete(msg.id);
        if (msg.error) w.reject(new Error(msg.error.message));
        else w.resolve(msg.result);
      };
    });
  }

  send(method, params = {}, timeout = 30_000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${method} timed out`)); }, timeout);
      this.waiting.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Run fn(...args) in the page and return its (JSON-able) result. */
  async eval(fn, ...args) {
    const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }

  async goto(url, timeout = 30_000) {
    await this.send('Page.navigate', { url });
    const end = Date.now() + timeout;
    await sleep(800);
    while (Date.now() < end) {
      const state = await this.eval(() => document.readyState).catch(() => '');
      if (state === 'complete') return;
      await sleep(500);
    }
  }

  /** Poll fn in the page until it returns something truthy (or time runs out). */
  async waitFor(fn, timeout = 15_000, ...args) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = await this.eval(fn, ...args).catch(() => null);
      if (v) return v;
      await sleep(500);
    }
    return null;
  }

  async close() {
    try { this.ws?.close(); } catch {}
    await fetch(`${this.base}/json/close/${this.id}`).catch(() => {});
  }
}
