import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  Heart,
  MessageCircle,
  Music,
  Pause,
  Play,
  Plus,
  Repeat2,
  Share2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { toCloudinaryOptimizedUrl } from '../lib/cloudinary';
import { useApp } from '../context/AppContext';
import type { ReelItem } from '../types';
import { Avatar, EmptyState, RichCaption, VerifiedBadge, formatCompactCount } from './DesignSystem';

const TRENDING_SOUNDS = [
  'Original Audio',
  'Midnight Pulse — Olivia Kaira',
  'Lakeside Embers — Field Audio',
  'Velvet Horizon — Studio Mix',
  'Sunbeam — Acoustic Sketch',
];

export const ShortsView: React.FC = () => {
  const { user, setAuthModalOpen, openProfile, showToast, setSection } = useApp();
  const [reels, setReels] = useState<ReelItem[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [muted, setMuted] = useState(true);
  const [paused, setPaused] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<any[]>([]);
  const [commentBody, setCommentBody] = useState('');

  const [uploadOpen, setUploadOpen] = useState(false);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [caption, setCaption] = useState('');
  const [soundName, setSoundName] = useState(TRENDING_SOUNDS[0]);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(15);
  const [uploading, setUploading] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);

  const loadReels = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await apiFetch<{ reels: ReelItem[] }>('/api/reels');
      const list = Array.isArray(res?.reels) ? res.reels : [];
      setReels(list);
      setActiveIdx((idx) => (list.length === 0 ? 0 : Math.min(idx, list.length - 1)));
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load Shorts right now.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReels();
  }, [loadReels]);

  const current = reels[activeIdx] || reels[0] || null;

  useEffect(() => {
    if (!current) return;
    apiFetch(`/api/reels/${current.id}/view`, { method: 'POST' })
      .then((res: any) => {
        setReels((prev) => prev.map((r) => (r.id === current.id ? { ...r, viewsCount: res.viewsCount } : r)));
      })
      .catch(() => {});
  }, [current?.id]);

  useEffect(() => {
    if (!videoRef.current) return;
    if (paused) {
      videoRef.current.pause();
    } else {
      videoRef.current.play().catch(() => {});
    }
  }, [paused, activeIdx]);

  const handleLike = async () => {
    if (!current) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiFetch<{ liked: boolean; likesCount: number }>(`/api/reels/${current.id}/like`, { method: 'POST' });
      setReels((prev) => prev.map((r) => (r.id === current.id ? { ...r, isLiked: res.liked, likesCount: res.likesCount } : r)));
    } catch (err: any) {
      showToast(err?.message || 'Could not like Short', 'error');
    }
  };

  const handleSave = async () => {
    if (!current) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiFetch<{ saved: boolean }>(`/api/reels/${current.id}/save`, { method: 'POST' });
      setReels((prev) => prev.map((r) => (r.id === current.id ? { ...r, isSaved: res.saved } : r)));
      showToast(res.saved ? 'Short saved' : 'Removed from saved', 'info');
    } catch (err: any) {
      showToast(err?.message || 'Could not save Short', 'error');
    }
  };

  const handleRepost = async () => {
    if (!current) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiFetch<{ repostsCount: number }>(`/api/reels/${current.id}/repost`, { method: 'POST' });
      setReels((prev) => prev.map((r) => (r.id === current.id ? { ...r, repostsCount: res.repostsCount } : r)));
      showToast('Reposted Short!', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not repost Short', 'error');
    }
  };

  const openComments = async () => {
    if (!current) return;
    setCommentsOpen(true);
    try {
      const res = await apiFetch<{ comments: any[] }>(`/api/reels/${current.id}/comments`);
      setComments(Array.isArray(res?.comments) ? res.comments : []);
    } catch (err: any) {
      showToast(err?.message || 'Could not load comments', 'error');
    }
  };

  const submitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!current || !commentBody.trim()) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      await apiFetch(`/api/reels/${current.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: commentBody.trim() }),
      });
      setCommentBody('');
      const res = await apiFetch<{ comments: any[] }>(`/api/reels/${current.id}/comments`);
      setComments(Array.isArray(res?.comments) ? res.comments : []);
      setReels((prev) => prev.map((r) => (r.id === current.id ? { ...r, commentsCount: r.commentsCount + 1 } : r)));
    } catch (err: any) {
      showToast(err?.message || 'Could not post comment', 'error');
    }
  };

  const handleUploadShort = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!videoFile) {
      showToast('Select a video file to publish.', 'error');
      return;
    }
    setUploading(true);
    try {
      const up = await uploadMediaFile(videoFile);
      await apiFetch('/api/reels', {
        method: 'POST',
        body: JSON.stringify({
          videoUrl: up.url,
          caption,
          soundName,
          trimStart,
          trimEnd,
          durationSeconds: Math.max(1, trimEnd - trimStart),
        }),
      });
      setUploadOpen(false);
      setVideoFile(null);
      setCaption('');
      await loadReels();
      setActiveIdx(0);
      showToast('Short video published!', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  if (loading) {
    return <div className="h-[75vh] max-w-md mx-auto rounded-3xl bg-white dark:bg-[#111318] animate-pulse" />;
  }

  if (loadError && !current) {
    return (
      <EmptyState
        icon={<Play className="w-6 h-6" />}
        title="Could not load Shorts"
        description={loadError}
        actionLabel="Retry"
        onAction={() => void loadReels()}
      />
    );
  }

  if (!current) {
    return (
      <EmptyState
        icon={<Play className="w-6 h-6" />}
        title="No Shorts yet"
        description="Record or upload a vertical short video to launch the Shorts feed."
        actionLabel="Upload Short"
        onAction={() => (user ? setUploadOpen(true) : setAuthModalOpen(true))}
      />
    );
  }

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="w-full max-w-[420px] flex items-center justify-between">
        <div>
          <h2 className="text-lg font-display font-bold">Shorts</h2>
          <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">
            {activeIdx + 1} / {reels.length} · Vertical Creator Feed
          </p>
        </div>
        <button
          type="button"
          onClick={() => (user ? setUploadOpen(true) : setAuthModalOpen(true))}
          className="px-4 py-2 rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" /> Upload Short
        </button>
      </div>

      {/* Vertical Player Card */}
      <div className="relative w-full max-w-[420px] aspect-[9/15] max-h-[76vh] rounded-3xl overflow-hidden bg-black border border-white/10 shadow-2xl">
        {current.videoUrl ? (
          <video
            ref={videoRef}
            key={current.id}
            src={toCloudinaryOptimizedUrl(current.videoUrl)}
            poster={current.posterUrl ? toCloudinaryOptimizedUrl(current.posterUrl, { width: 900 }) : undefined}
            autoPlay
            loop
            muted={muted}
            playsInline
            onClick={() => setPaused((p) => !p)}
            className="w-full h-full object-cover cursor-pointer"
          />
        ) : (
          <div onClick={() => setPaused((p) => !p)} className="relative w-full h-full cursor-pointer">
            <img
              src={toCloudinaryOptimizedUrl(current.posterUrl || '', { width: 900 })}
              alt={current.caption}
              referrerPolicy="no-referrer"
              className={`w-full h-full object-cover transition-transform duration-[4000ms] ${paused ? 'scale-100' : 'scale-105'}`}
            />
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              {paused && (
                <div className="w-16 h-16 rounded-full bg-black/60 backdrop-blur-sm flex items-center justify-center text-white">
                  <Play className="w-7 h-7 fill-white ml-0.5" />
                </div>
              )}
            </div>
          </div>
        )}

        {/* Top Controls */}
        <div className="absolute top-3 right-3 flex items-center gap-2 z-10">
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-label={paused ? 'Play' : 'Pause'}
            className="w-9 h-9 rounded-full bg-black/55 backdrop-blur-sm text-white flex items-center justify-center"
          >
            {paused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? 'Unmute' : 'Mute'}
            className="w-9 h-9 rounded-full bg-black/55 backdrop-blur-sm text-white flex items-center justify-center"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
        </div>

        {/* Right Action Rail (Matching UI Mockup) */}
        <div className="absolute right-3 bottom-24 z-10 flex flex-col items-center gap-4">
          <button type="button" onClick={() => void handleLike()} className="flex flex-col items-center gap-1 text-white">
            <div className={`w-11 h-11 rounded-full flex items-center justify-center backdrop-blur-md ${current.isLiked ? 'bg-rose-500/30 text-rose-400' : 'bg-black/45'}`}>
              <Heart className={`w-5 h-5 ${current.isLiked ? 'fill-rose-500 text-rose-500' : ''}`} />
            </div>
            <span className="text-[11px] font-mono">{formatCompactCount(current.likesCount)}</span>
          </button>

          <button type="button" onClick={() => void openComments()} className="flex flex-col items-center gap-1 text-white">
            <div className="w-11 h-11 rounded-full bg-black/45 backdrop-blur-md flex items-center justify-center">
              <MessageCircle className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-mono">{formatCompactCount(current.commentsCount)}</span>
          </button>

          <button type="button" onClick={() => void handleRepost()} className="flex flex-col items-center gap-1 text-white">
            <div className="w-11 h-11 rounded-full bg-black/45 backdrop-blur-md flex items-center justify-center">
              <Repeat2 className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-mono">{formatCompactCount(current.repostsCount)}</span>
          </button>

          <button type="button" onClick={() => void handleSave()} className="flex flex-col items-center gap-1 text-white">
            <div className={`w-11 h-11 rounded-full flex items-center justify-center backdrop-blur-md ${current.isSaved ? 'bg-[#8B5CF6]/40 text-[#B9A5FF]' : 'bg-black/45'}`}>
              <Bookmark className={`w-5 h-5 ${current.isSaved ? 'fill-[#B9A5FF]' : ''}`} />
            </div>
            <span className="text-[11px] font-mono">Save</span>
          </button>

          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(`${window.location.origin}/?reel=${current.id}`).catch(() => {});
              showToast('Short link copied!', 'success');
            }}
            className="flex flex-col items-center gap-1 text-white"
          >
            <div className="w-11 h-11 rounded-full bg-black/45 backdrop-blur-md flex items-center justify-center">
              <Share2 className="w-5 h-5" />
            </div>
          </button>
        </div>

        {/* Bottom Scrim & Metadata */}
        <div className="absolute inset-x-0 bottom-0 p-4 pt-16 bg-gradient-to-t from-black/90 via-black/50 to-transparent text-white pr-16">
          <button
            type="button"
            onClick={() => current.author?.username && openProfile(current.author.username)}
            className="flex items-center gap-2.5 text-left mb-2"
          >
            <Avatar
              src={current.author?.avatarUrl || ''}
              name={current.author?.displayName || current.author?.username || 'Creator'}
              size="sm"
            />
            <div>
              <div className="flex items-center gap-1 text-sm font-semibold">
                {current.author?.displayName || current.author?.username || 'Creator'}
                {current.author?.isVerified && <VerifiedBadge />}
              </div>
              <p className="text-xs text-white/70">@{current.author?.username || 'creator'} · {formatCompactCount(current.viewsCount || 0)} views</p>
            </div>
          </button>

          <p className="text-xs leading-relaxed text-white/90 line-clamp-3">
            <RichCaption text={current.caption} onHashtagClick={() => setSection('explore')} onMentionClick={openProfile} />
          </p>

          <div className="mt-2.5 flex items-center gap-1.5 text-xs text-[#B9A5FF]">
            <Music className="w-3.5 h-3.5" />
            <span className="truncate">{current.soundName}</span>
          </div>
        </div>

        {/* Vertical Swipe Navigation Buttons */}
        <div className="absolute left-3 top-1/2 -translate-y-1/2 flex flex-col gap-2 z-10">
          <button
            type="button"
            disabled={activeIdx === 0}
            onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
            aria-label="Previous short"
            className="w-9 h-9 rounded-full bg-black/50 text-white flex items-center justify-center disabled:opacity-30 hover:bg-black/80"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={activeIdx >= reels.length - 1}
            onClick={() => setActiveIdx((i) => Math.min(reels.length - 1, i + 1))}
            aria-label="Next short"
            className="w-9 h-9 rounded-full bg-black/50 text-white flex items-center justify-center disabled:opacity-30 hover:bg-black/80"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Comments Drawer */}
      {commentsOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-display font-bold">Comments ({comments.length})</h3>
              <button type="button" onClick={() => setCommentsOpen(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-3">
              {comments.length === 0 ? (
                <p className="text-xs text-[#9699A5] text-center py-4">No comments yet.</p>
              ) : (
                comments.map((c) => (
                  <div key={c.id} className="flex items-start gap-2.5">
                    <Avatar src={c.avatar_url} name={c.display_name || c.username} size="xs" />
                    <div className="text-xs">
                      <span className="font-semibold">@{c.username}</span>
                      <p className="mt-0.5 text-[#090B10] dark:text-white/90">{c.body}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
            <form onSubmit={submitComment} className="flex gap-2">
              <input
                type="text"
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="Write a comment..."
                className="flex-1 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2 text-xs"
              />
              <button type="submit" className="px-4 py-2 rounded-xl bg-[#8B5CF6] text-white text-xs font-medium">
                Send
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Upload Short Modal */}
      {uploadOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleUploadShort}
            className="w-full max-w-md rounded-3xl bg-white dark:bg-[#111318] border border-white/10 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-bold">Upload Short Video</h3>
              <button type="button" onClick={() => setUploadOpen(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <label className="flex flex-col items-center justify-center p-6 rounded-2xl border-2 border-dashed border-[#8B5CF6]/40 cursor-pointer hover:border-[#8B5CF6]">
              <Plus className="w-6 h-6 text-[#8B5CF6] mb-1" />
              <span className="text-xs font-medium">{videoFile ? videoFile.name : 'Choose vertical video (.mp4 / .webm)'}</span>
              <input type="file" accept="video/*" className="hidden" onChange={(e) => setVideoFile(e.target.files?.[0] || null)} />
            </label>
            <textarea
              rows={3}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="Caption with #hashtags and @mentions..."
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 p-3 text-sm"
            />
            <div>
              <label className="block text-xs text-[#9699A5] mb-1">Trending Sound</label>
              <select
                value={soundName}
                onChange={(e) => setSoundName(e.target.value)}
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 px-3 py-2 text-xs"
              >
                {TRENDING_SOUNDS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-[#9699A5] mb-1">Trim Start (sec)</label>
                <input
                  type="number"
                  min={0}
                  value={trimStart}
                  onChange={(e) => setTrimStart(Number(e.target.value))}
                  className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-[#9699A5] mb-1">Trim End (sec)</label>
                <input
                  type="number"
                  min={1}
                  value={trimEnd}
                  onChange={(e) => setTrimEnd(Number(e.target.value))}
                  className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 px-3 py-2 font-mono"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={uploading || !videoFile}
              className="w-full rounded-xl bg-[#8B5CF6] py-3 text-sm font-semibold text-white disabled:opacity-50"
            >
              {uploading ? 'Uploading...' : 'Publish Short'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
