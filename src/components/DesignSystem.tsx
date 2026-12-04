import React, { useState } from 'react';
import { BadgeCheck, Download, Moon, Sun, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { toCloudinaryOptimizedUrl } from '../lib/cloudinary';

export const BrandMark: React.FC<{ size?: number }> = ({ size = 32 }) => (
  <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true" className="shrink-0">
    <rect width="64" height="64" rx="16" fill="#090B10" className="stroke-[#8B5CF6]/40" strokeWidth="1.5" />
    <circle cx="32" cy="32" r="21" stroke="#8B5CF6" strokeWidth="3.5" />
    <circle cx="32" cy="32" r="13.5" stroke="#B9A5FF" strokeWidth="2" strokeDasharray="4 3" />
    <path d="M21 26L26.5 39L32 28.5L37.5 39L43 26" stroke="#FFFFFF" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const Avatar: React.FC<{
  src?: string;
  name?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  ring?: boolean;
  online?: boolean;
}> = ({ src, name, size = 'md', ring = false, online = false }) => {
  const [failed, setFailed] = useState(false);
  const safeName = (name || 'Wheel').trim() || 'Wheel';
  const sizes: Record<string, string> = {
    xs: 'w-7 h-7 text-xs',
    sm: 'w-9 h-9 text-xs',
    md: 'w-11 h-11 text-sm',
    lg: 'w-14 h-14 text-base',
    xl: 'w-20 h-20 text-xl',
  };
  const initials = safeName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || 'W';

  return (
    <div className={`relative inline-flex shrink-0 ${ring ? 'p-0.5 rounded-full bg-gradient-to-tr from-[#8B5CF6] to-[#B9A5FF]' : ''}`}>
      <div
        className={`${sizes[size]} rounded-full overflow-hidden flex items-center justify-center font-display font-semibold bg-[#181B22] text-white border border-black/10 dark:border-white/10`}
      >
        {src && !failed ? (
          <img
            src={toCloudinaryOptimizedUrl(src, { width: 256 })}
            alt={safeName}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <span>{initials}</span>
        )}
      </div>
      {online && (
        <span
          title="Online"
          className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 ring-2 ring-[#090B10]"
        />
      )}
    </div>
  );
};

export const VerifiedBadge: React.FC = () => (
  <BadgeCheck className="w-4 h-4 text-[#8B5CF6] inline-block shrink-0" aria-label="Verified account" />
);

export const ThemeToggle: React.FC<{ theme: 'dark' | 'light'; onToggle: () => void }> = ({ theme, onToggle }) => (
  <button
    type="button"
    onClick={onToggle}
    aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
    className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#111318] text-[#090B10] dark:text-white hover:border-[#8B5CF6]/50 transition-colors"
  >
    {theme === 'dark' ? <Sun className="w-4 h-4 text-[#B9A5FF]" /> : <Moon className="w-4 h-4 text-[#8B5CF6]" />}
  </button>
);

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] px-4 py-2.5 text-sm font-medium text-white transition-colors whitespace-nowrap"
      >
        <Download className="w-4 h-4" />
        Install Wheel of Words
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="w-full flex items-center justify-center gap-2 rounded-xl border border-black/10 dark:border-white/10 px-4 py-2 text-xs font-medium text-[#090B10] dark:text-[#B9A5FF] hover:border-[#8B5CF6] transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          Install on iOS
        </button>
        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-6">
              <h3 className="text-lg font-display font-semibold">Install on iPhone or iPad</h3>
              <p className="mt-2 text-sm text-[#5A5F72] dark:text-[#9699A5] leading-relaxed">
                1. Tap the <strong>Share</strong> icon in Safari.<br />
                2. Choose <strong>Add to Home Screen</strong> to launch Wheel of Words as an app.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-xl bg-[#8B5CF6] py-2.5 text-sm font-medium text-white"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;
  return (
    <div className="fixed bottom-20 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg">
      <WifiOff className="w-3.5 h-3.5" />
      Offline Mode — Viewing cached content
    </div>
  );
};

export const EmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ icon, title, description, actionLabel, onAction }) => (
  <div className="flex flex-col items-center justify-center text-center py-14 px-6 rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#111318]">
    <div className="w-12 h-12 rounded-2xl bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#B9A5FF] flex items-center justify-center mb-4">
      {icon}
    </div>
    <h3 className="text-base font-display font-semibold">{title}</h3>
    <p className="mt-1.5 text-sm text-[#5A5F72] dark:text-[#9699A5] max-w-sm">{description}</p>
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="mt-5 px-5 py-2.5 rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white text-sm font-medium transition-colors"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

export const RichCaption: React.FC<{
  text?: string | null;
  onHashtagClick?: (tag: string) => void;
  onMentionClick?: (username: string) => void;
}> = ({ text, onHashtagClick, onMentionClick }) => {
  const tokens = String(text || '').split(/([#@][a-zA-Z0-9_]+)/g);
  return (
    <span>
      {tokens.map((part, idx) => {
        if (part.startsWith('#') && part.length > 1) {
          const tag = part.slice(1).toLowerCase();
          return (
            <button
              key={idx}
              type="button"
              onClick={() => onHashtagClick?.(tag)}
              className="text-[#8B5CF6] dark:text-[#B9A5FF] hover:underline font-medium"
            >
              {part}
            </button>
          );
        }
        if (part.startsWith('@') && part.length > 1) {
          const username = part.slice(1).toLowerCase();
          return (
            <button
              key={idx}
              type="button"
              onClick={() => onMentionClick?.(username)}
              className="text-[#8B5CF6] dark:text-[#B9A5FF] hover:underline font-medium"
            >
              {part}
            </button>
          );
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
      })}
    </span>
  );
};

export function formatCompactCount(n?: number | null): string {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return 'now';
  const normalized = iso.includes('T') ? (iso.endsWith('Z') ? iso : `${iso}Z`) : `${iso.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return 'now';
  const diffSec = Math.max(1, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}
