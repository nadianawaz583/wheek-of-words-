export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  REALTIME_HUB: DurableObjectNamespace;
  SESSION_SECRET?: string;
  ADMIN_PASSCODE?: string;
  CLOUDINARY_CLOUD_NAME?: string;
  CLOUDINARY_API_KEY?: string;
  CLOUDINARY_API_SECRET?: string;
  CLOUDINARY_FOLDER?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  TURN_SERVER_URL?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  VITE_FCM_VAPID_KEY?: string;
}

export interface SessionPayload {
  userId: string;
  username: string;
  role: string;
  exp: number;
}

export interface Variables {
  auth?: SessionPayload;
}

export interface HonoEnv {
  Bindings: Env;
  Variables: Variables;
}
