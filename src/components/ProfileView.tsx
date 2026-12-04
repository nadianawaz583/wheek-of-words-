import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Bookmark,
  Camera,
  Check,
  ExternalLink,
  Flag,
  Lock,
  MessageSquare,
  Pencil,
  Play,
  Settings,
  Share2,
  Shield,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { useApp } from '../context/AppContext';
import type { PostItem, ReelItem, UserProfile } from '../types';
import { Avatar, EmptyState, VerifiedBadge, formatCompactCount } from './DesignSystem';
import { PostCard } from './FeedView';

function getSafeExternalUrl(rawUrl: string): string | null {
  try {
    const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const parsed = new URL(normalized);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const ProfileView: React.FC = () => {
  const { user, viewedUsername, openProfile, openConversation, setAuthModalOpen, refreshUser, showToast, setSection } = useApp();
  const targetUsername = viewedUsername || user?.username || 'eleanor_rosie';

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [posts, setPosts] = useState<PostItem[]>([]);
  const [reels, setReels] = useState<ReelItem[]>([]);
  const [savedPosts, setSavedPosts] = useState<PostItem[]>([]);
  const [highlights, setHighlights] = useState<any[]>([]);
  const [followersList, setFollowersList] = useState<any[]>([]);
  const [followingList, setFollowingList] = useState<any[]>([]);
  const [activeTab, setActiveTab] = useState<'videos' | 'photos' | 'reels' | 'saved'>('photos');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [listModal, setListModal] = useState<'followers' | 'following' | null>(null);
  const [editModal, setEditModal] = useState(false);
  const [settingsModal, setSettingsModal] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportReason, setReportReason] = useState('');

  // Edit profile state
  const [editDisplay, setEditDisplay] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editBio, setEditBio] = useState('');
  const [editWebsite, setEditWebsite] = useState('');
  const [editPrivate, setEditPrivate] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Security / 2FA / Follow Requests state
  const [followRequests, setFollowRequests] = useState<any[]>([]);
  const [twoFaSecret, setTwoFaSecret] = useState<{ secret: string; currentCodePreview: string } | null>(null);
  const [twoFaCode, setTwoFaCode] = useState('');

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await apiFetch<any>(`/api/profiles/${encodeURIComponent(targetUsername)}`);
      if (!res?.profile) {
        throw new Error('Profile not found');
      }
      setProfile(res.profile);
      setPosts(Array.isArray(res.posts) ? res.posts : []);
      setReels(Array.isArray(res.reels) ? res.reels : []);
      setSavedPosts(Array.isArray(res.savedPosts) ? res.savedPosts : []);
      setHighlights(Array.isArray(res.highlights) ? res.highlights : []);
      setFollowersList(Array.isArray(res.followersList) ? res.followersList : []);
      setFollowingList(Array.isArray(res.followingList) ? res.followingList : []);
      setEditDisplay(res.profile.displayName || '');
      setEditUsername(res.profile.username || '');
      setEditBio(res.profile.bio || '');
      setEditWebsite(res.profile.website || '');
      setEditPrivate(Boolean(res.profile.isPrivate));
    } catch (err: any) {
      setProfile(null);
      setLoadError(err?.message || 'Could not load profile');
    } finally {
      setLoading(false);
    }
  }, [targetUsername]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const isOwnProfile = Boolean(user && profile && user.id === profile.id);

  useEffect(() => {
    if (isOwnProfile && settingsModal) {
      apiFetch<{ requests: any[] }>('/api/follow-requests')
        .then((r) => setFollowRequests(r.requests || []))
        .catch(() => {});
    }
  }, [isOwnProfile, settingsModal]);

  const handleFollow = async () => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!profile) return;
    try {
      const res = await apiFetch<{ followStatus: 'pending' | 'accepted' | null }>(`/api/profiles/${profile.id}/follow`, {
        method: 'POST',
      });
      await loadProfile();
      showToast(
        res.followStatus === 'pending' ? 'Follow request sent' : res.followStatus === 'accepted' ? 'Following' : 'Unfollowed',
        'info',
      );
    } catch (err: any) {
      showToast(err?.message || 'Could not update follow status', 'error');
    }
  };

  const handleMessageUser = async () => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!profile) return;
    try {
      const res = await apiFetch<{ conversation: { id: string } }>('/api/conversations/direct', {
        method: 'POST',
        body: JSON.stringify({ peerId: profile.id }),
      });
      openConversation(res.conversation.id);
    } catch (err: any) {
      showToast(err?.message || 'Could not start direct message', 'error');
    }
  };

  const handleBlock = async () => {
    if (!user || !profile) return;
    try {
      const res = await apiFetch<{ blocked: boolean }>(`/api/profiles/${profile.id}/block`, { method: 'POST' });
      showToast(res.blocked ? `Blocked @${profile.username}` : `Unblocked @${profile.username}`, 'info');
      setSection('feed');
    } catch (err: any) {
      showToast(err?.message || 'Could not update block status', 'error');
    }
  };

  const handleSubmitReportUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !profile || !reportReason.trim()) return;
    try {
      await apiFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({ targetType: 'user', targetId: profile.id, reason: reportReason.trim() }),
      });
      setReportModalOpen(false);
      setReportReason('');
      showToast('User reported to moderation', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not submit report', 'error');
    }
  };

  const handleShareProfile = async () => {
    if (!profile) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/?u=${profile.username}`);
      showToast('Profile link copied!', 'success');
    } catch {
      showToast(`@${profile.username}`, 'info');
    }
  };

  const handleUploadImage = async (kind: 'avatar' | 'cover', file: File | null) => {
    if (!file) return;
    try {
      const uploaded = await uploadMediaFile(file);
      await apiFetch('/api/profiles/me', {
        method: 'PATCH',
        body: JSON.stringify(kind === 'avatar' ? { avatarUrl: uploaded.url } : { coverUrl: uploaded.url }),
      });
      await refreshUser();
      await loadProfile();
      showToast(`${kind === 'avatar' ? 'Profile photo' : 'Cover image'} updated`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not upload profile image', 'error');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEdit(true);
    try {
      await apiFetch('/api/profiles/me', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: editDisplay,
          username: editUsername,
          bio: editBio,
          website: editWebsite,
          isPrivate: editPrivate,
        }),
      });
      await refreshUser();
      setEditModal(false);
      openProfile(editUsername);
      showToast('Profile updated!', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Update failed', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRespondFollowRequest = async (followerId: string, accept: boolean) => {
    try {
      await apiFetch(`/api/follow-requests/${followerId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ accept }),
      });
      setFollowRequests((prev) => prev.filter((r) => r.user_id !== followerId));
      await loadProfile();
    } catch (err: any) {
      showToast(err?.message || 'Could not update follow request', 'error');
    }
  };

  const handleSetup2FA = async () => {
    try {
      const res = await apiFetch<{ secret: string; currentCodePreview: string }>('/api/auth/2fa/setup', { method: 'POST' });
      setTwoFaSecret(res);
    } catch (err: any) {
      showToast(err?.message || 'Could not initialize 2FA', 'error');
    }
  };

  const handleToggle2FA = async (enable: boolean) => {
    try {
      await apiFetch('/api/auth/2fa/toggle', {
        method: 'POST',
        body: JSON.stringify({ enable, code: twoFaCode }),
      });
      await refreshUser();
      setTwoFaSecret(null);
      setTwoFaCode('');
      showToast(enable ? 'Two-factor authentication enabled!' : '2FA disabled', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not update 2FA settings', 'error');
    }
  };

  if (loading) {
    return <div className="h-96 rounded-3xl bg-white dark:bg-[#111318] animate-pulse" />;
  }

  if (!profile) {
    return (
      <EmptyState
        icon={<Users className="w-6 h-6" />}
        title="Profile unavailable"
        description={loadError || `We couldn't find @${targetUsername}.`}
        actionLabel="Back to Discover"
        onAction={() => setSection('feed')}
      />
    );
  }

  const safeWebsiteUrl = profile.website ? getSafeExternalUrl(profile.website) : null;
  const videoPosts = posts.filter((p) => (p.media || []).some((m) => m.media_type === 'video'));
  const photoPosts = posts.filter((p) => (p.media || []).some((m) => m.media_type === 'image') || (p.media || []).length === 0);

  return (
    <div className="space-y-5">
      {/* Cover + Profile Header Card */}
      <div className="rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] overflow-hidden">
        <div className="relative h-36 sm:h-44 bg-gradient-to-tr from-[#1B1330] via-[#111318] to-[#2B174D]">
          {profile.coverUrl && (
            <img src={profile.coverUrl} alt="Cover" referrerPolicy="no-referrer" className="w-full h-full object-cover opacity-80" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#111318] via-transparent to-black/30" />

          {isOwnProfile && (
            <label className="absolute top-3 right-3 px-3 py-1.5 rounded-xl bg-black/60 backdrop-blur-sm text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer hover:bg-black/80">
              <Camera className="w-3.5 h-3.5" />
              Cover
              <input type="file" accept="image/*" className="hidden" onChange={(e) => void handleUploadImage('cover', e.target.files?.[0] || null)} />
            </label>
          )}
        </div>

        <div className="px-6 pb-6 -mt-12 relative flex flex-col items-center text-center">
          <div className="relative">
            <Avatar src={profile.avatarUrl} name={profile.displayName} size="xl" ring />
            {isOwnProfile && (
              <label
                title="Change avatar"
                className="absolute bottom-0 right-0 w-7 h-7 rounded-full bg-[#8B5CF6] text-white flex items-center justify-center cursor-pointer shadow-lg"
              >
                <Camera className="w-3.5 h-3.5" />
                <input type="file" accept="image/*" className="hidden" onChange={(e) => void handleUploadImage('avatar', e.target.files?.[0] || null)} />
              </label>
            )}
          </div>

          <div className="mt-3 flex items-center gap-1.5">
            <h2 className="text-xl font-display font-bold">{profile.displayName}</h2>
            {profile.isVerified && <VerifiedBadge />}
            {profile.isPrivate && <Lock className="w-4 h-4 text-[#9699A5]" />}
          </div>
          <p className="text-xs font-mono text-[#5A5F72] dark:text-[#9699A5]">@{profile.username}</p>

          {profile.bio && <p className="mt-2.5 text-sm text-[#5A5F72] dark:text-[#9699A5] max-w-md">{profile.bio}</p>}

          {safeWebsiteUrl && (
            <a
              href={safeWebsiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1.5 inline-flex items-center gap-1 text-xs text-[#8B5CF6] dark:text-[#B9A5FF] hover:underline"
            >
              <ExternalLink className="w-3 h-3" />
              {profile.website}
            </a>
          )}

          {/* Tabular Metrics Row */}
          <div className="mt-5 grid grid-cols-3 gap-6 sm:gap-10">
            <button type="button" onClick={() => setListModal('followers')} className="text-center hover:opacity-80">
              <div className="text-lg font-display font-bold tabular-nums">{formatCompactCount(profile.followersCount)}</div>
              <div className="text-xs text-[#5A5F72] dark:text-[#9699A5]">Followers</div>
            </button>
            <button type="button" onClick={() => setListModal('following')} className="text-center hover:opacity-80">
              <div className="text-lg font-display font-bold tabular-nums">{formatCompactCount(profile.followingCount)}</div>
              <div className="text-xs text-[#5A5F72] dark:text-[#9699A5]">Following</div>
            </button>
            <div className="text-center">
              <div className="text-lg font-display font-bold tabular-nums">{formatCompactCount(profile.likesTotal || 0)}</div>
              <div className="text-xs text-[#5A5F72] dark:text-[#9699A5]">Likes</div>
            </div>
          </div>

          {/* Primary Actions */}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5 w-full max-w-sm">
            {isOwnProfile ? (
              <>
                <button
                  type="button"
                  onClick={() => setEditModal(true)}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white text-sm font-medium inline-flex items-center justify-center gap-2"
                >
                  <Pencil className="w-4 h-4" /> Edit Profile
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsModal(true)}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#F0F2F8] dark:bg-[#181B22] border border-black/10 dark:border-white/10 text-sm font-medium inline-flex items-center justify-center gap-2"
                >
                  <Settings className="w-4 h-4" /> Security
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleFollow()}
                  className={`flex-1 min-h-[42px] rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors ${
                    profile.followStatus === 'accepted'
                      ? 'bg-[#181B22] text-white border border-white/15'
                      : profile.followStatus === 'pending'
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                        : 'bg-[#8B5CF6] hover:bg-[#7C3AED] text-white'
                  }`}
                >
                  {profile.followStatus === 'accepted' ? (
                    <>
                      <UserCheck className="w-4 h-4" /> Following
                    </>
                  ) : profile.followStatus === 'pending' ? (
                    'Requested'
                  ) : (
                    <>
                      <UserPlus className="w-4 h-4" /> Follow
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleMessageUser()}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#F0F2F8] dark:bg-[#23262F] text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  <MessageSquare className="w-4 h-4" /> Message
                </button>
                <button
                  type="button"
                  onClick={() => void handleBlock()}
                  title="Block user"
                  className="min-h-[42px] min-w-[42px] rounded-xl border border-black/10 dark:border-white/10 inline-flex items-center justify-center text-[#9699A5] hover:text-red-400"
                >
                  <Ban className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => (user ? setReportModalOpen(true) : setAuthModalOpen(true))}
                  title="Report user"
                  className="min-h-[42px] min-w-[42px] rounded-xl border border-black/10 dark:border-white/10 inline-flex items-center justify-center text-[#9699A5] hover:text-amber-400"
                >
                  <Flag className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleShareProfile()}
              title="Share profile"
              className="min-h-[42px] min-w-[42px] rounded-xl border border-black/10 dark:border-white/10 inline-flex items-center justify-center text-[#9699A5] hover:text-[#B9A5FF]"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Story Highlights */}
      {highlights.length > 0 && (
        <div className="flex items-center gap-4 overflow-x-auto no-scrollbar px-1">
          {highlights.map((hl) => (
            <div key={hl.id} className="flex flex-col items-center gap-1.5 shrink-0">
              <Avatar src={hl.cover_url} name={hl.title} size="lg" ring />
              <span className="text-xs text-[#5A5F72] dark:text-[#9699A5]">{hl.title}</span>
            </div>
          ))}
        </div>
      )}

      {/* Private Account Lock */}
      {!profile.canViewContent ? (
        <EmptyState
          icon={<Lock className="w-6 h-6" />}
          title="This Account is Private"
          description="Follow this creator to view their photos, videos, and Reels once approved."
          actionLabel={profile.followStatus === 'pending' ? 'Request Pending' : 'Send Follow Request'}
          onAction={() => void handleFollow()}
        />
      ) : (
        <>
          {/* Profile Media Tabs */}
          <div className="flex items-center border-b border-black/10 dark:border-white/10">
            {(
              [
                { id: 'photos', label: 'Photos' },
                { id: 'videos', label: 'Videos' },
                { id: 'reels', label: 'Reels' },
                ...(isOwnProfile ? [{ id: 'saved', label: 'Saved' }] : []),
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as any)}
                className={`flex-1 py-3 text-sm font-medium border-b-2 transition-colors ${
                  activeTab === tab.id
                    ? 'border-[#8B5CF6] text-[#090B10] dark:text-white'
                    : 'border-transparent text-[#5A5F72] dark:text-[#9699A5] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'photos' && (
            <div className="space-y-4">
              {photoPosts.length === 0 ? (
                <EmptyState icon={<Camera className="w-6 h-6" />} title="No posts yet" description="Photos and stories shared here will appear in this grid." />
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {photoPosts.map((p) => {
                    const thumb = p.media[0]?.media_url;
                    return (
                      <div key={p.id} className="group relative aspect-square rounded-2xl overflow-hidden bg-[#111318] border border-white/5">
                        {thumb ? (
                          <img src={thumb} alt={p.caption} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                        ) : (
                          <div className="p-3 text-xs flex items-center justify-center h-full text-center">{p.caption}</div>
                        )}
                        <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/80 to-transparent text-white text-xs flex items-center justify-between">
                          <span className="font-mono">{formatCompactCount(p.likesCount)} likes</span>
                          <span className="font-mono">{formatCompactCount(p.commentsCount)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === 'videos' && (
            <div className="space-y-4">
              {videoPosts.length === 0 ? (
                <EmptyState icon={<Play className="w-6 h-6" />} title="No video posts yet" description="Uploaded video posts appear here." />
              ) : (
                videoPosts.map((p) => (
                  <PostCard key={p.id} post={p} onUpdated={() => void loadProfile()} onHashtagClick={() => setSection('explore')} />
                ))
              )}
            </div>
          )}

          {activeTab === 'reels' && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {reels.length === 0 ? (
                <div className="col-span-full">
                  <EmptyState icon={<Play className="w-6 h-6" />} title="No Shorts yet" description="Short vertical videos created by this user appear here." />
                </div>
              ) : (
                reels.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSection('shorts')}
                    className="relative aspect-[9/14] rounded-2xl overflow-hidden bg-[#111318] text-left group"
                  >
                    {r.posterUrl ? (
                      <img src={r.posterUrl} alt={r.caption} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                    ) : (
                      <video src={r.videoUrl} className="w-full h-full object-cover" />
                    )}
                    <div className="absolute inset-x-0 bottom-0 p-2.5 bg-gradient-to-t from-black/85 to-transparent text-white text-xs flex items-center gap-1">
                      <Play className="w-3 h-3 fill-white" />
                      <span className="font-mono">{formatCompactCount(r.viewsCount)}</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          )}

          {activeTab === 'saved' && isOwnProfile && (
            <div className="space-y-4">
              {savedPosts.length === 0 ? (
                <EmptyState icon={<Bookmark className="w-6 h-6" />} title="No saved posts" description="Bookmark posts from the feed to revisit them here." />
              ) : (
                savedPosts.map((p) => (
                  <PostCard key={p.id} post={p} onUpdated={() => void loadProfile()} onHashtagClick={() => setSection('explore')} />
                ))
              )}
            </div>
          )}
        </>
      )}

      {/* Followers / Following Modal */}
      {listModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-display font-bold capitalize">{listModal}</h3>
              <button type="button" onClick={() => setListModal(null)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-2.5 max-h-72 overflow-y-auto">
              {(listModal === 'followers' ? followersList : followingList).map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    setListModal(null);
                    openProfile(u.username);
                  }}
                  className="w-full flex items-center gap-3 p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 text-left"
                >
                  <Avatar src={u.avatar_url} name={u.display_name} size="sm" />
                  <div>
                    <div className="text-sm font-semibold flex items-center gap-1">
                      {u.display_name}
                      {Boolean(u.is_verified) && <VerifiedBadge />}
                    </div>
                    <p className="text-xs text-[#9699A5]">@{u.username}</p>
                  </div>
                </button>
              ))}
              {(listModal === 'followers' ? followersList : followingList).length === 0 && (
                <p className="text-xs text-[#9699A5] text-center py-6">No users in this list yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {editModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProfile}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-6 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-bold">Edit Profile</h3>
              <button type="button" onClick={() => setEditModal(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label className="block text-xs text-[#9699A5] mb-1">Display Name</label>
              <input
                type="text"
                required
                value={editDisplay}
                onChange={(e) => setEditDisplay(e.target.value)}
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#9699A5] mb-1">Username</label>
              <input
                type="text"
                required
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-[#9699A5] mb-1">Bio</label>
              <textarea
                rows={3}
                value={editBio}
                onChange={(e) => setEditBio(e.target.value)}
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#9699A5] mb-1">Website</label>
              <input
                type="text"
                value={editWebsite}
                onChange={(e) => setEditWebsite(e.target.value)}
                placeholder="https://..."
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2 text-sm"
              />
            </div>
            <label className="flex items-center justify-between p-3 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10]">
              <div>
                <p className="text-sm font-medium">Private Account</p>
                <p className="text-xs text-[#9699A5]">Only approved followers see your posts</p>
              </div>
              <input type="checkbox" checked={editPrivate} onChange={(e) => setEditPrivate(e.target.checked)} className="w-4 h-4 accent-[#8B5CF6]" />
            </label>
            <button type="submit" disabled={savingEdit} className="w-full rounded-xl bg-[#8B5CF6] py-2.5 text-sm font-semibold text-white">
              {savingEdit ? 'Saving...' : 'Save Changes'}
            </button>
          </form>
        </div>
      )}

      {/* Security, 2FA, & Follow Requests Modal */}
      {settingsModal && isOwnProfile && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-md rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-bold flex items-center gap-2">
                <Shield className="w-5 h-5 text-[#8B5CF6]" /> Privacy & Security
              </h3>
              <button type="button" onClick={() => setSettingsModal(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Follow Requests */}
            <div>
              <h4 className="text-xs font-semibold text-[#9699A5] mb-2 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" /> Pending Follow Requests ({followRequests.length})
              </h4>
              {followRequests.length === 0 ? (
                <p className="text-xs text-[#9699A5]">No pending follow requests.</p>
              ) : (
                <div className="space-y-2">
                  {followRequests.map((req) => (
                    <div key={req.id} className="flex items-center justify-between p-2.5 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10">
                      <span className="text-xs font-medium">@{req.username}</span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleRespondFollowRequest(req.user_id, true)}
                          className="px-2.5 py-1 rounded-lg bg-[#8B5CF6] text-white text-xs"
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRespondFollowRequest(req.user_id, false)}
                          className="px-2.5 py-1 rounded-lg bg-black/10 dark:bg-white/10 text-xs"
                        >
                          Decline
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2FA Management */}
            <div className="pt-4 border-t border-black/10 dark:border-white/10 space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold">Two-Factor Authentication</p>
                  <p className="text-xs text-[#9699A5]">{user?.twoFactorEnabled ? 'Enabled on account' : 'Add authenticator verification'}</p>
                </div>
                {user?.twoFactorEnabled ? (
                  <button
                    type="button"
                    onClick={() => void handleToggle2FA(false)}
                    className="px-3 py-1.5 rounded-xl bg-red-500/15 text-red-400 text-xs font-medium"
                  >
                    Disable
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSetup2FA()}
                    className="px-3 py-1.5 rounded-xl bg-[#8B5CF6] text-white text-xs font-medium"
                  >
                    Enable 2FA
                  </button>
                )}
              </div>

              {twoFaSecret && (
                <div className="p-3 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-[#8B5CF6]/40 space-y-2 text-xs">
                  <p className="text-[#5A5F72] dark:text-[#9699A5]">Secret Key: <span className="font-mono text-[#090B10] dark:text-white">{twoFaSecret.secret}</span></p>
                  <p className="text-[#5A5F72] dark:text-[#9699A5]">Current Authenticator Code: <span className="font-mono font-bold text-[#8B5CF6] dark:text-[#B9A5FF]">{twoFaSecret.currentCodePreview}</span></p>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={twoFaCode}
                      onChange={(e) => setTwoFaCode(e.target.value)}
                      placeholder="Enter 6-digit code"
                      className="flex-1 rounded-lg bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 px-2.5 py-1.5 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => void handleToggle2FA(true)}
                      className="px-3 py-1.5 rounded-lg bg-[#8B5CF6] text-white font-medium inline-flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" /> Confirm
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Online & Last Seen Privacy */}
            <div className="pt-4 border-t border-black/10 dark:border-white/10 space-y-2.5">
              <label className="flex items-center justify-between text-xs">
                <span>Show Online Status</span>
                <input
                  type="checkbox"
                  defaultChecked={user?.settings?.showOnlineStatus ?? true}
                  onChange={(e) =>
                    void apiFetch('/api/settings', {
                      method: 'PATCH',
                      body: JSON.stringify({ showOnlineStatus: e.target.checked }),
                    }).catch((err: any) => showToast(err?.message || 'Could not save setting', 'error'))
                  }
                  className="accent-[#8B5CF6]"
                />
              </label>
              <label className="flex items-center justify-between text-xs">
                <span>Show Last Seen Timestamp</span>
                <input
                  type="checkbox"
                  defaultChecked={user?.settings?.showLastSeen ?? true}
                  onChange={(e) =>
                    void apiFetch('/api/settings', {
                      method: 'PATCH',
                      body: JSON.stringify({ showLastSeen: e.target.checked }),
                    }).catch((err: any) => showToast(err?.message || 'Could not save setting', 'error'))
                  }
                  className="accent-[#8B5CF6]"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Report User Modal */}
      {reportModalOpen && profile && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitReportUser}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-display font-bold">Report @{profile.username}</h3>
              <button type="button" onClick={() => setReportModalOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              rows={3}
              required
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="Explain why you are reporting this account..."
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 p-3 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReportModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-black/10 dark:border-white/10 text-xs"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-amber-600 text-white text-xs font-semibold">
                Submit Report
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
