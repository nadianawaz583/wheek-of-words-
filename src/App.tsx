import React, { useEffect, useState } from 'react';
import {
  Bell,
  Camera,
  Compass,
  Film,
  Home,
  LogIn,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  Radio,
  Search,
  Shield,
  User as UserIcon,
  X,
} from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { apiFetch } from './lib/api';
import type { AppSection } from './types';
import { Avatar, BrandMark, OfflineIndicator, PWAInstallButton, ThemeToggle, VerifiedBadge, formatCompactCount } from './components/DesignSystem';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthModal } from './components/AuthModal';
import { FeedView } from './components/FeedView';
import { ExploreView } from './components/ExploreView';
import { ShortsView } from './components/ShortsView';
import { CameraStudioView } from './components/CameraStudioView';
import { MessagingView } from './components/MessagingView';
import { LiveStreamView } from './components/LiveStreamView';
import { NotificationsView } from './components/NotificationsView';
import { ProfileView } from './components/ProfileView';
import { AdminDashboardView } from './components/AdminDashboardView';
import { CallOverlay } from './components/CallOverlay';

const SECTION_TITLES: Record<AppSection, string> = {
  feed: 'Discover',
  explore: 'Search',
  shorts: 'Shorts',
  camera: 'Camera Studio',
  messages: 'Messages',
  live: 'Live',
  notifications: 'Activity',
  profile: 'Profile',
  admin: 'Admin Console',
};

const RightDiscoveryRail: React.FC = () => {
  const { user, setAuthModalOpen, openProfile, setSection, showToast } = useApp();
  const [creators, setCreators] = useState<any[]>([]);
  const [tags, setTags] = useState<{ tag: string; usage_count: number }[]>([]);
  const [liveCount, setLiveCount] = useState(0);

  const loadRail = async () => {
    try {
      const [exp, liveRes] = await Promise.all([apiFetch<any>('/api/explore'), apiFetch<{ streams: any[] }>('/api/live')]);
      setCreators((Array.isArray(exp?.users) ? exp.users : []).filter((u: any) => u && u.id !== user?.id).slice(0, 4));
      setTags((Array.isArray(exp?.hashtags) ? exp.hashtags : []).slice(0, 5));
      setLiveCount((Array.isArray(liveRes?.streams) ? liveRes.streams : []).filter((s: any) => s?.status === 'live').length);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadRail();
  }, [user?.id]);

  const handleQuickFollow = async (targetId: string) => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      await apiFetch(`/api/profiles/${targetId}/follow`, { method: 'POST' });
      showToast('Updated follow status', 'success');
      void loadRail();
    } catch (err: any) {
      showToast(err?.message || 'Could not update follow status', 'error');
    }
  };

  return (
    <aside className="hidden xl:flex flex-col gap-5 w-[310px] shrink-0 sticky top-6 h-fit">
      <div className="rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-display font-bold">Suggested Creators</h3>
          <button type="button" onClick={() => setSection('explore')} className="text-xs text-[#8B5CF6] dark:text-[#B9A5FF] hover:underline">
            See all
          </button>
        </div>
        <div className="space-y-3">
          {creators.length === 0 ? (
            <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">Discover creators in Search.</p>
          ) : (
            creators.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2.5">
                <button type="button" onClick={() => openProfile(c.username)} className="flex items-center gap-2.5 min-w-0 text-left">
                  <Avatar src={c.avatarUrl} name={c.displayName || c.username} size="sm" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate flex items-center gap-1">
                      {c.displayName || c.username}
                      {c.isVerified && <VerifiedBadge />}
                    </div>
                    <p className="text-[11px] text-[#5A5F72] dark:text-[#9699A5] truncate">
                      @{c.username} · {formatCompactCount(c.followersCount)}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => void handleQuickFollow(c.id)}
                  className="px-3 py-1.5 rounded-xl bg-[#8B5CF6]/15 hover:bg-[#8B5CF6] text-[#8B5CF6] dark:text-[#B9A5FF] hover:text-white text-xs font-medium transition-colors shrink-0"
                >
                  Follow
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-5 space-y-3">
        <h3 className="text-sm font-display font-bold">Trending Tags</h3>
        <div className="divide-y divide-black/5 dark:divide-white/5">
          {tags.length === 0 ? (
            <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">No trending tags yet.</p>
          ) : (
            tags.map((t) => (
              <button
                key={t.tag}
                type="button"
                onClick={() => setSection('explore')}
                className="w-full py-2 flex items-center justify-between text-xs hover:text-[#B9A5FF]"
              >
                <span className="font-medium">#{t.tag}</span>
                <span className="font-mono text-[#9699A5]">{t.usage_count}</span>
              </button>
            ))
          )}
        </div>
      </div>

      {liveCount > 0 && (
        <button
          type="button"
          onClick={() => setSection('live')}
          className="rounded-3xl bg-gradient-to-br from-[#8B5CF6]/20 to-[#111318] border border-[#8B5CF6]/40 p-5 text-left space-y-1.5 hover:border-[#8B5CF6] transition-colors"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[#B9A5FF]">
            <Radio className="w-4 h-4 text-[#8B5CF6]" />
            {liveCount} Active Live Stream
          </div>
          <p className="text-xs text-[#9699A5]">Join live creator Q&As and real-time chat rooms.</p>
        </button>
      )}

      <PWAInstallButton />
    </aside>
  );
};

const Shell: React.FC = () => {
  const {
    user,
    theme,
    toggleTheme,
    section,
    setSection,
    viewedUsername,
    openProfile,
    setAuthModalOpen,
    logout,
    unreadNotifsCount,
    toast,
  } = useApp();

  const [composeOpen, setComposeOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems: { id: AppSection; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'feed', label: 'Discover', icon: <Home className="w-5 h-5" /> },
    { id: 'explore', label: 'Explore', icon: <Compass className="w-5 h-5" /> },
    { id: 'shorts', label: 'Shorts', icon: <Film className="w-5 h-5" /> },
    { id: 'camera', label: 'Camera', icon: <Camera className="w-5 h-5" /> },
    { id: 'messages', label: 'Messages', icon: <MessageCircle className="w-5 h-5" /> },
    { id: 'live', label: 'Live', icon: <Radio className="w-5 h-5" /> },
    { id: 'notifications', label: 'Activity', icon: <Bell className="w-5 h-5" />, badge: unreadNotifsCount },
    { id: 'profile', label: 'Profile', icon: <UserIcon className="w-5 h-5" /> },
    { id: 'admin', label: 'Admin', icon: <Shield className="w-5 h-5" /> },
  ];

  const handleNav = (id: AppSection) => {
    if (id === 'profile') {
      openProfile(user?.username || 'eleanor_rosie');
    } else {
      setSection(id);
    }
    setMobileMenuOpen(false);
  };

  const isWideView = section === 'messages' || section === 'camera' || section === 'live' || section === 'admin';
  const currentTitle = SECTION_TITLES[section] || 'Wheel of Words';

  return (
    <div className="min-h-screen wow-aura bg-[#F7F8FC] dark:bg-[#090B10] text-[#090B10] dark:text-white transition-colors">
      <div className="max-w-[1440px] mx-auto flex min-h-screen">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex flex-col justify-between w-[248px] shrink-0 sticky top-0 h-screen border-r border-black/10 dark:border-white/[0.08] p-5 bg-white/70 dark:bg-[#090B10]/80 backdrop-blur-md">
          <div className="space-y-6">
            <button type="button" onClick={() => setSection('feed')} className="flex items-center gap-3 text-left">
              <BrandMark size={36} />
              <div>
                <div className="text-base font-display font-bold leading-tight whitespace-nowrap">Wheel of Words</div>
                <div className="text-[11px] text-[#5A5F72] dark:text-[#9699A5]">Connect. Create. Share.</div>
              </div>
            </button>

            <nav className="space-y-1">
              {navItems.map((item) => {
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNav(item.id)}
                    className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#8B5CF6] text-white'
                        : 'text-[#5A5F72] dark:text-[#9699A5] hover:text-[#090B10] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      {item.icon}
                      {item.label}
                    </span>
                    {item.badge !== undefined && item.badge > 0 && (
                      <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${active ? 'bg-white text-[#8B5CF6]' : 'bg-[#8B5CF6] text-white'}`}>
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <button
              type="button"
              onClick={() => {
                if (!user) setAuthModalOpen(true);
                else {
                  setSection('feed');
                  setComposeOpen(true);
                }
              }}
              className="w-full py-3 rounded-2xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-lg shadow-[#8B5CF6]/20 transition-colors"
            >
              <Plus className="w-4 h-4" /> Create Post
            </button>
          </div>

          {/* Bottom User & Theme Bar */}
          <div className="pt-4 border-t border-black/10 dark:border-white/[0.08] space-y-3">
            <div className="flex items-center justify-between gap-2">
              {user ? (
                <button
                  type="button"
                  onClick={() => openProfile(user.username)}
                  className="flex items-center gap-2.5 min-w-0 text-left"
                >
                  <Avatar src={user.avatarUrl} name={user.displayName} size="sm" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold truncate">{user.displayName}</p>
                    <p className="text-[11px] font-mono text-[#9699A5] truncate">@{user.username}</p>
                  </div>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="flex-1 py-2 px-3 rounded-xl bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#B9A5FF] text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <LogIn className="w-3.5 h-3.5" /> Sign In
                </button>
              )}

              <div className="flex items-center gap-1.5 shrink-0">
                <ThemeToggle theme={theme} onToggle={toggleTheme} />
                {user && (
                  <button
                    type="button"
                    onClick={() => void logout()}
                    title="Sign Out"
                    className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-black/10 dark:border-white/10 text-[#9699A5] hover:text-red-400"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </aside>

        {/* Main Content + Mobile Header */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Compact Mobile Header */}
          <header className="lg:hidden sticky top-0 z-30 h-14 px-4 flex items-center justify-between bg-[#F7F8FC]/85 dark:bg-[#090B10]/80 backdrop-blur-md border-b border-black/5 dark:border-white/[0.06]">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="w-10 h-10 rounded-full bg-white dark:bg-white/10 border border-black/10 dark:border-white/10 flex items-center justify-center"
            >
              <Menu className="w-4 h-4" />
            </button>
            <h1 className="text-base font-display font-bold truncate">{currentTitle}</h1>
            <button
              type="button"
              onClick={() => handleNav('notifications')}
              aria-label="Notifications"
              className="relative w-10 h-10 rounded-full bg-white dark:bg-white/10 border border-black/10 dark:border-white/10 flex items-center justify-center"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifsCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#8B5CF6] text-white text-[10px] font-mono flex items-center justify-center">
                  {unreadNotifsCount}
                </span>
              )}
            </button>
          </header>

          {/* Main Workspace Grid with Per-Page Error Boundaries */}
          <main className="flex-1 flex justify-center gap-7 px-3 sm:px-6 pt-4 sm:pt-6 pb-28 lg:pb-10">
            <div className={`w-full ${isWideView ? 'max-w-[960px]' : 'max-w-[660px]'}`}>
              {section === 'feed' && (
                <ErrorBoundary sectionName="Discover Feed" resetKey={section} onGoHome={() => setSection('feed')}>
                  <FeedView composeOpen={composeOpen} setComposeOpen={setComposeOpen} />
                </ErrorBoundary>
              )}
              {section === 'explore' && (
                <ErrorBoundary sectionName="Explore & Search" resetKey={section} onGoHome={() => setSection('feed')}>
                  <ExploreView />
                </ErrorBoundary>
              )}
              {section === 'shorts' && (
                <ErrorBoundary sectionName="Shorts" resetKey={section} onGoHome={() => setSection('feed')}>
                  <ShortsView />
                </ErrorBoundary>
              )}
              {section === 'camera' && (
                <ErrorBoundary sectionName="Camera Studio" resetKey={section} onGoHome={() => setSection('feed')}>
                  <CameraStudioView />
                </ErrorBoundary>
              )}
              {section === 'messages' && (
                <ErrorBoundary sectionName="Messages" resetKey={section} onGoHome={() => setSection('feed')}>
                  <MessagingView />
                </ErrorBoundary>
              )}
              {section === 'live' && (
                <ErrorBoundary sectionName="Live Streams" resetKey={section} onGoHome={() => setSection('feed')}>
                  <LiveStreamView />
                </ErrorBoundary>
              )}
              {section === 'notifications' && (
                <ErrorBoundary sectionName="Activity & Notifications" resetKey={section} onGoHome={() => setSection('feed')}>
                  <NotificationsView />
                </ErrorBoundary>
              )}
              {section === 'profile' && (
                <ErrorBoundary sectionName="Profile" resetKey={`${section}:${viewedUsername || ''}`} onGoHome={() => setSection('feed')}>
                  <ProfileView />
                </ErrorBoundary>
              )}
              {section === 'admin' && (
                <ErrorBoundary sectionName="Admin Console" resetKey={section} onGoHome={() => setSection('feed')}>
                  <AdminDashboardView />
                </ErrorBoundary>
              )}
            </div>

            {!isWideView && (
              <ErrorBoundary sectionName="Suggested Creators" compact>
                <RightDiscoveryRail />
              </ErrorBoundary>
            )}
          </main>
        </div>
      </div>

      {/* Floating Mobile Bottom Navigation */}
      <nav className="lg:hidden fixed bottom-3 inset-x-4 z-40 max-w-md mx-auto h-14 rounded-full bg-[#111318]/90 backdrop-blur-xl border border-white/15 px-3 flex items-center justify-around shadow-2xl">
        <button
          type="button"
          onClick={() => handleNav('feed')}
          aria-label="Home"
          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full ${
            section === 'feed' ? 'text-white' : 'text-[#9699A5]'
          }`}
        >
          <Home className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => handleNav('explore')}
          aria-label="Search"
          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full ${
            section === 'explore' ? 'text-white' : 'text-[#9699A5]'
          }`}
        >
          <Search className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (!user) setAuthModalOpen(true);
            else {
              setSection('feed');
              setComposeOpen(true);
            }
          }}
          aria-label="Create"
          className="w-12 h-12 rounded-full bg-[#8B5CF6] text-white flex items-center justify-center shadow-lg shadow-[#8B5CF6]/40 active:scale-95 transition-transform"
        >
          <Plus className="w-6 h-6" />
        </button>

        <button
          type="button"
          onClick={() => handleNav('messages')}
          aria-label="Messages"
          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full ${
            section === 'messages' ? 'text-white' : 'text-[#9699A5]'
          }`}
        >
          <MessageCircle className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => handleNav('profile')}
          aria-label="Profile"
          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full ${
            section === 'profile' ? 'text-white' : 'text-[#9699A5]'
          }`}
        >
          <UserIcon className="w-5 h-5" />
        </button>
      </nav>

      {/* Mobile Drawer Menu */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex">
          <div className="w-72 bg-white dark:bg-[#111318] h-full p-5 flex flex-col justify-between border-r border-white/10">
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <BrandMark size={30} />
                  <span className="font-display font-bold text-sm">Wheel of Words</span>
                </div>
                <button type="button" onClick={() => setMobileMenuOpen(false)}>
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="space-y-1">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNav(item.id)}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium ${
                      section === item.id ? 'bg-[#8B5CF6] text-white' : 'text-[#9699A5]'
                    }`}
                  >
                    {item.icon}
                    {item.label}
                  </button>
                ))}
              </div>
              <PWAInstallButton />
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-white/10">
              {user ? (
                <button
                  type="button"
                  onClick={() => {
                    void logout();
                    setMobileMenuOpen(false);
                  }}
                  className="text-xs text-red-400 inline-flex items-center gap-1.5"
                >
                  <LogOut className="w-4 h-4" /> Sign Out (@{user.username})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setAuthModalOpen(true);
                  }}
                  className="px-4 py-2 rounded-xl bg-[#8B5CF6] text-white text-xs font-semibold"
                >
                  Sign In / Register
                </button>
              )}
              <ThemeToggle theme={theme} onToggle={toggleTheme} />
            </div>
          </div>
          <div className="flex-1" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Global Overlays inside Error Boundaries */}
      <ErrorBoundary sectionName="Authentication Modal" compact>
        <AuthModal />
      </ErrorBoundary>
      <ErrorBoundary sectionName="Call Overlay" compact>
        <CallOverlay />
      </ErrorBoundary>
      <OfflineIndicator />

      {toast && (
        <div
          className={`fixed top-5 right-5 z-50 px-4 py-2.5 rounded-xl text-xs font-medium shadow-xl border ${
            toast.type === 'error'
              ? 'bg-red-950/90 border-red-500/40 text-red-200'
              : toast.type === 'success'
                ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-200'
                : 'bg-[#111318] border-[#8B5CF6]/40 text-white'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary sectionName="Wheel of Words" onReset={() => window.location.reload()}>
      <AppProvider>
        <Shell />
      </AppProvider>
    </ErrorBoundary>
  );
}
