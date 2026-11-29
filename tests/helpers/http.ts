import { io, type Socket } from 'socket.io-client';
import { createSession, sessionCookieName } from '../../src/server/auth/sessions';
import type { Ctx } from '../../src/server/domain/context';

export const ORIGIN = 'http://localhost:5173';

/** Minimal cookie-jar HTTP client for integration tests. */
export class TestClient {
  cookies = new Map<string, string>();
  csrf: string | null = null;

  constructor(readonly base: string) {}

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async req(method: string, path: string, body?: unknown, opts: { csrf?: boolean; origin?: string | null; raw?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (this.cookies.size) headers.cookie = this.cookieHeader();
    if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
    if (body !== undefined && !(body instanceof FormData)) headers['content-type'] = 'application/json';
    if ((opts.csrf ?? true) && this.csrf && method !== 'GET') headers['x-csrf-token'] = this.csrf;
    const res = await fetch(this.base + path, {
      method,
      headers,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const idx = pair!.indexOf('=');
      const k = pair!.slice(0, idx);
      const v = pair!.slice(idx + 1);
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || v === '') this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    if (opts.raw) return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
    const text = await res.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json, headers: res.headers, text };
  }

  /**
   * Sign in as a user directly (captains have no password; the emailed-code flow
   * itself is covered in login-code.test.ts).
   */
  async loginAs(ctx: Ctx, userId: string) {
    const { token } = await createSession(ctx.db, ctx.config, userId, {});
    this.cookies.set(sessionCookieName(ctx.config), token);
    const me = await this.req('GET', '/api/auth/me');
    if (me.status !== 200) throw new Error(`session failed ${me.status}`);
    this.csrf = me.json.csrfToken;
    return me.json;
  }

  async login(username: string, password: string) {
    const r = await this.req('POST', '/api/auth/login', { username, password });
    if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.json)}`);
    this.csrf = r.json.csrfToken;
    return r.json;
  }

  socket(auth: Record<string, unknown> = {}): Socket {
    return io(this.base, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: { cookie: this.cookieHeader(), origin: ORIGIN },
      auth,
    });
  }
}

export function connect(socket: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', (e) => reject(e));
  });
}

export function emitAck<T = any>(socket: Socket, event: string, payload: unknown, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    socket.timeout(timeoutMs).emit(event, payload, (err: unknown, res: T) => (err ? reject(err) : resolve(res)));
  });
}

export function waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 5000, intervalMs = 25): Promise<T> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const v = fn();
      if (v) return resolve(v as T);
      if (Date.now() - start > timeoutMs) return reject(new Error('waitFor timed out'));
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}
