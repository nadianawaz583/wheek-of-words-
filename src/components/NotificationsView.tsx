import React, { useEffect, useState } from 'react';
import { Bell, CheckCheck, PhoneCall, PhoneIncoming, PhoneMissed, Radio, UserCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useApp } from '../context/AppContext';
import { Avatar, EmptyState, formatRelativeTime } from './DesignSystem';

export const NotificationsView: React.FC = () => {
  const { user, notifications, markAllNotifsRead, setAuthModalOpen, openProfile, openConversation, setSection, showToast } = useApp();
  const [tab, setTab] = useState<'activity' | 'calls'>('activity');
  const [calls, setCalls] = useState<any[]>([]);
  const [fcmReady, setFcmReady] = useState(false);

  useEffect(() => {
    if (!user) return;
    apiFetch<{ calls: any[] }>('/api/calls')
      .then((res) => setCalls(res.calls || []))
      .catch(() => {});
    apiFetch<{ fcmConfigured: boolean }>('/api/auth/integrations-status')
      .then((res) => setFcmReady(res.fcmConfigured))
      .catch(() => {});
  }, [user, tab]);

  if (!user) {
    return (
      <EmptyState
        icon={<Bell className="w-6 h-6" />}
        title="Notifications require an account"
        description="Sign in to track likes, comments, follow requests, messages, and call history."
        actionLabel="Sign In / Register"
        onAction={() => setAuthModalOpen(true)}
      />
    );
  }

  const handleFollowRequestResponse = async (actorId: string, accept: boolean) => {
    try {
      await apiFetch(`/api/follow-requests/${actorId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ accept }),
      });
      showToast(accept ? 'Follow request accepted' : 'Request declined', 'info');
    } catch (err: any) {
      showToast(err?.message || 'Could not update follow request', 'error');
    }
  };

  const requestPushPermission = async () => {
    if (typeof Notification === 'undefined') {
      showToast('Browser notifications not supported here.', 'error');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      showToast(perm === 'granted' ? 'Desktop push alerts enabled!' : 'Permission declined', perm === 'granted' ? 'success' : 'info');
    } catch {
      showToast('Browser notifications are blocked in this preview.', 'info');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex p-1 rounded-xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10">
          <button
            type="button"
            onClick={() => setTab('activity')}
            className={`px-4 py-1.5 rounded-lg text-xs font-medium ${tab === 'activity' ? 'bg-[#8B5CF6] text-white' : 'text-[#9699A5]'}`}
          >
            Activity
          </button>
          <button
            type="button"
            onClick={() => setTab('calls')}
            className={`px-4 py-1.5 rounded-lg text-xs font-medium ${tab === 'calls' ? 'bg-[#8B5CF6] text-white' : 'text-[#9699A5]'}`}
          >
            Call History
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void requestPushPermission()}
            className="px-3 py-1.5 rounded-xl border border-black/10 dark:border-white/10 text-xs font-medium hover:border-[#8B5CF6]"
          >
            {fcmReady ? 'FCM Ready · Enable Alerts' : 'Enable Browser Alerts'}
          </button>
          {tab === 'activity' && notifications.length > 0 && (
            <button
              type="button"
              onClick={() => void markAllNotifsRead()}
              className="px-3 py-1.5 rounded-xl bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#B9A5FF] text-xs font-medium inline-flex items-center gap-1"
            >
              <CheckCheck className="w-3.5 h-3.5" /> Mark all read
            </button>
          )}
        </div>
      </div>

      {tab === 'activity' ? (
        notifications.length === 0 ? (
          <EmptyState
            icon={<Bell className="w-6 h-6" />}
            title="All caught up"
            description="Likes, comments, follows, mentions, and live stream notifications appear here in real time."
          />
        ) : (
          <div className="rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] divide-y divide-black/5 dark:divide-white/5 overflow-hidden">
            {notifications.map((n) => (
              <div
                key={n.id}
                className={`p-4 flex items-center justify-between gap-3 ${!n.isRead ? 'bg-[#8B5CF6]/[0.06]' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (n.type === 'message' && n.entityId) openConversation(n.entityId);
                    else if (n.type === 'live') setSection('live');
                    else if (n.actor?.username) openProfile(n.actor.username);
                  }}
                  className="flex items-center gap-3 text-left min-w-0 flex-1"
                >
                  <Avatar src={n.actor?.avatarUrl} name={n.actor?.displayName || n.title} size="sm" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{n.title}</p>
                    <p className="text-xs text-[#5A5F72] dark:text-[#9699A5] truncate">{n.body}</p>
                  </div>
                </button>

                <div className="flex items-center gap-2 shrink-0">
                  {n.type === 'follow_request' && n.actor && (
                    <button
                      type="button"
                      onClick={() => void handleFollowRequestResponse(n.actor!.id, true)}
                      className="px-2.5 py-1 rounded-lg bg-[#8B5CF6] text-white text-xs font-medium inline-flex items-center gap-1"
                    >
                      <UserCheck className="w-3 h-3" /> Accept
                    </button>
                  )}
                  <span className="text-xs font-mono text-[#9699A5]">{formatRelativeTime(n.createdAt)}</span>
                </div>
              </div>
            ))}
          </div>
        )
      ) : calls.length === 0 ? (
        <EmptyState
          icon={<PhoneCall className="w-6 h-6" />}
          title="No call history yet"
          description="Voice and video calls placed from Messages are logged here."
        />
      ) : (
        <div className="rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] divide-y divide-black/5 dark:divide-white/5 overflow-hidden">
          {calls.map((c) => {
            const isCaller = c.caller_id === user.id;
            const peerName = isCaller ? c.callee_display_name || c.callee_username : c.caller_display_name || c.caller_username;
            const peerAvatar = isCaller ? c.callee_avatar_url : c.caller_avatar_url;
            return (
              <div key={c.id} className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Avatar src={peerAvatar} name={peerName || 'Call'} size="sm" />
                  <div>
                    <p className="text-sm font-semibold">{peerName || 'Peer'}</p>
                    <p className="text-xs text-[#9699A5] flex items-center gap-1.5">
                      {c.status === 'missed' ? (
                        <PhoneMissed className="w-3.5 h-3.5 text-red-400" />
                      ) : (
                        <PhoneIncoming className="w-3.5 h-3.5 text-[#8B5CF6]" />
                      )}
                      {c.call_type} call · {c.status}
                    </p>
                  </div>
                </div>
                <div className="text-right text-xs font-mono text-[#9699A5]">
                  <div>{c.duration_seconds ? `${c.duration_seconds}s` : '—'}</div>
                  <div>{formatRelativeTime(c.started_at)}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
