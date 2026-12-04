import type { SessionPayload } from './auth.ts';

export interface Env {
  DB: D1Database;
  MEDIA_BUCKET: R2Bucket;
  REALTIME_HUB: DurableObjectNamespace;
  ASSETS: Fetcher;
  SESSION_SECRET?: string;
  ADMIN_PASSCODE?: string;
  TURN_SERVER_URL?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  VITE_FCM_VAPID_KEY?: string;
}

export interface RouteContext {
  request: Request;
  env: Env;
  ctx: ExecutionContext;
  url: URL;
  params: Record<string, string>;
  auth?: SessionPayload;
  viaCookie: boolean;
  responseHeaders: Headers;
}

export type RouteHandler = (rc: RouteContext) => Promise<Response> | Response;

interface RegisteredRoute {
  method: string;
  segments: string[];
  paramNames: (string | null)[];
  handler: RouteHandler;
}

export class WorkerRouter {
  private routes: RegisteredRoute[] = [];

  private add(method: string, path: string, handler: RouteHandler) {
    const clean = path === '/' ? '' : path.replace(/^\/+|\/+$/g, '');
    const parts = clean ? clean.split('/') : [];
    const paramNames = parts.map((p) => (p.startsWith(':') ? p.slice(1) : null));
    this.routes.push({ method, segments: parts, paramNames, handler });
  }

  get(path: string, handler: RouteHandler) {
    this.add('GET', path, handler);
  }

  post(path: string, handler: RouteHandler) {
    this.add('POST', path, handler);
  }

  patch(path: string, handler: RouteHandler) {
    this.add('PATCH', path, handler);
  }

  delete(path: string, handler: RouteHandler) {
    this.add('DELETE', path, handler);
  }

  async handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response | null> {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/^\/+|\/+$/g, '');
    const reqParts = pathname ? pathname.split('/') : [];
    const method = request.method.toUpperCase();

    for (const route of this.routes) {
      if (route.method !== method) continue;
      if (route.segments.length !== reqParts.length) continue;

      const params: Record<string, string> = {};
      let matched = true;
      for (let i = 0; i < route.segments.length; i++) {
        const paramName = route.paramNames[i];
        if (paramName) {
          params[paramName] = decodeURIComponent(reqParts[i]);
        } else if (route.segments[i] !== reqParts[i]) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;

      const rc: RouteContext = {
        request,
        env,
        ctx,
        url,
        params,
        viaCookie: false,
        responseHeaders: new Headers(),
      };
      const res = await route.handler(rc);
      if (rc.responseHeaders.has('Set-Cookie')) {
        const cloned = new Response(res.body, res);
        for (const cookie of rc.responseHeaders.getSetCookie()) {
          cloned.headers.append('Set-Cookie', cookie);
        }
        return cloned;
      }
      return res;
    }

    return null;
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function readJson<T = Record<string, any>>(request: Request): Promise<T> {
  try {
    const text = await request.text();
    if (!text) return {} as T;
    return JSON.parse(text) as T;
  } catch {
    return {} as T;
  }
}
