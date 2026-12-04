import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiFetch, getAuthToken, setAuthToken } from '../lib/api';
import type { AppSection, NotificationItem, UserProfile } from '../types';

export interface IncomingCallSignal {
  callId: string;
  fromUserId: string;
  callType: 'audio' | 'video';
  offer: RTCSessionDescriptionInit;
  conversationId?: string;
  caller?: { id: string; username: string; display_name: string; avatar_url: string };
}

interface AppContextValue {
  user: UserProfile | null;
  authLoading: boolean;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  section: AppSection;
  setSection: (s: AppSection) => void;
  viewedUsername: string | null;
  openProfile: (username: string) => void;
  activeConversationId: string | null;
  openConversation: (convId: string) => void;
  authModalOpen: boolean;
  setAuthModalOpen: (open: boolean) => void;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
  onlineUsers: Set<string>;
  notifications: NotificationItem[];
  unreadNotifsCount: number;
  refreshNotifications: () => Promise<void>;
  markAllNotifsRead: () => Promise<void>;
  wsSend: (payload: Record<string, unknown>) => void;
  subscribeWs: (listener: (msg: any) => void) => () => void;
  incomingCall: IncomingCallSignal | null;
  setIncomingCall: (c: IncomingCallSignal | null) => void;
  outgoingCallTarget: { userId: string; displayName: string; avatarUrl: string; callType: 'audio' | 'video'; conversationId?: string } | null;
  startCall: (target: { userId: string; displayName: string; avatarUrl: string; callType: 'audio' | 'video'; conversationId?: string }) => void;
  clearCall: () => void;
  toast: { message: string; type: 'success' | 'error' | 'info' } | null;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [section, setSection] = useState<AppSection>('feed');
  const [viewedUsername, setViewedUsername] = useState<string | null>(null);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(new Set());
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [incomingCall, setIncomingCall] = useState<IncomingCallSignal | null>(null);
  const [outgoingCallTarget, setOutgoingCallTarget] = useState<AppContextValue['outgoingCallTarget']>(null);
  const [toast, setToast] = useState<AppContextValue['toast']>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const listenersRef = useRef<Set<(msg: any) => void>>(new Set());

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setToast({ message, type });
    window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 3600);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#090B10' : '#F7F8FC');
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      if (user) {
        apiFetch('/api/settings', { method: 'PATCH', body: JSON.stringify({ theme: next }) }).catch(() => {});
      }
      return next;
    });
  }, [user]);

  const refreshNotifications = useCallback(async () => {
    try {
      const data = await apiFetch<{ notifications: NotificationItem[] }>('/api/notifications');
      setNotifications(data.notifications || []);
    } catch {
      // Guest or offline
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiFetch<{ user: UserProfile | null }>('/api/auth/me');
      setUser(data.user);
      if (data.user?.settings?.theme) {
        setTheme(data.user.settings.theme);
      }
    } catch {
      setUser(null);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    if (user) {
      void refreshNotifications();
    } else {
      setNotifications([]);
    }
  }, [user, refreshNotifications]);

  // Real-time WebSocket connection
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token = getAuthToken();
      const wsUrl = `${proto}//${window.location.host}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;
      const sock = new WebSocket(wsUrl);
      wsRef.current = sock;

      sock.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'ws:connected' && Array.isArray(msg.onlineUsers)) {
            setOnlineUsers(new Set(msg.onlineUsers));
          } else if (msg.type === 'presence:update') {
            setOnlineUsers((prev) => {
              const next = new Set(prev);
              if (msg.online) next.add(msg.userId);
              else next.delete(msg.userId);
              return next;
            });
          } else if (msg.type === 'notification:new' && msg.notification) {
            setNotifications((prev) => [msg.notification, ...prev]);
          } else if (msg.type === 'call:offer') {
            setIncomingCall({
              callId: msg.callId,
              fromUserId: msg.fromUserId,
              callType: msg.callType === 'video' ? 'video' : 'audio',
              offer: msg.offer,
              conversationId: msg.conversationId,
              caller: msg.caller,
            });
          }

          for (const listener of listenersRef.current) {
            listener(msg);
          }
        } catch {
          // ignore
        }
      };

      sock.onclose = () => {
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [user?.id]);

  const wsSend = useCallback((payload: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  }, []);

  const subscribeWs = useCallback((listener: (msg: any) => void) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const logout = useCallback(async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setAuthToken(null);
    setUser(null);
    setSection('feed');
    showToast('Signed out', 'info');
  }, [showToast]);

  const openProfile = useCallback((username: string) => {
    setViewedUsername(username);
    setSection('profile');
  }, []);

  const openConversation = useCallback((convId: string) => {
    setActiveConversationId(convId);
    setSection('messages');
  }, []);

  const markAllNotifsRead = useCallback(async () => {
    await apiFetch('/api/notifications/read-all', { method: 'POST' });
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
  }, []);

  const startCall = useCallback(
    (target: NonNullable<AppContextValue['outgoingCallTarget']>) => {
      if (!user) {
        setAuthModalOpen(true);
        return;
      }
      setOutgoingCallTarget(target);
    },
    [user],
  );

  const clearCall = useCallback(() => {
    setIncomingCall(null);
    setOutgoingCallTarget(null);
  }, []);

  const unreadNotifsCount = notifications.filter((n) => !n.isRead).length;

  return (
    <AppContext.Provider
      value={{
        user,
        authLoading,
        theme,
        toggleTheme,
        section,
        setSection,
        viewedUsername,
        openProfile,
        activeConversationId,
        openConversation,
        authModalOpen,
        setAuthModalOpen,
        refreshUser,
        logout,
        onlineUsers,
        notifications,
        unreadNotifsCount,
        refreshNotifications,
        markAllNotifsRead,
        wsSend,
        subscribeWs,
        incomingCall,
        setIncomingCall,
        outgoingCallTarget,
        startCall,
        clearCall,
        toast,
        showToast,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
