// Optional Supabase Cloud Adapter configuration status.
// When VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are configured, external cloud sync can be enabled
// alongside the active Express + SQLite + WebSocket full-stack engine.

export const supabaseConfig = {
  url: import.meta.env.VITE_SUPABASE_URL || '',
  anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY || '',
  isConfigured: Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY),
};
