import React, { useCallback, useEffect, useState } from 'react';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Flag,
  Heart,
  ImagePlus,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Repeat2,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { toCloudinaryOptimizedUrl } from '../lib/cloudinary';
import { useApp } from '../context/AppContext';
import type { CommentItem, PostItem } from '../types';
import { Avatar, EmptyState, RichCaption, VerifiedBadge, formatCompactCount, formatRelativeTime } from './DesignSystem';
import { ErrorBoundary } from './ErrorBoundary';
import { StoriesBar } from './StoriesBar';

const CATEGORIES = ['Creative', 'Photography', 'Cinema', 'Art', 'Music', 'Travel', 'Tech'];

export const PostCard: React.FC<{
  post: PostItem;
  onUpdated: () => void;
  onHashtagClick: (tag: string) => void;
}> = ({ post, onUpdated, onHashtagClick }) => {
  const { user, setAuthModalOpen, openProfile, showToast } = useApp();
  const [liked, setLiked] = useState(Boolean(post.isLiked));
  const [likesCount, setLikesCount] = useState(post.likesCount || 0);
  const [saved, setSaved] = useState(Boolean(post.isSaved));
  const [mediaIndex, setMediaIndex] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);

  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentBody, setCommentBody] = useState('');
  const [replyTo, setReplyTo] = useState<CommentItem | null>(null);
  const [commentsCount, setCommentsCount] = useState(post.commentsCount || 0);

  const [editing, setEditing] = useState(false);
  const [editCaption, setEditCaption] = useState(post.caption || '');
  const [editLocation, setEditLocation] = useState(post.location || '');

  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('');

  useEffect(() => {
    setLiked(Boolean(post.isLiked));
    setLikesCount(post.likesCount || 0);
    setSaved(Boolean(post.isSaved));
    setCommentsCount(post.commentsCount || 0);
    setMediaIndex(0);
  }, [post]);

  const mediaList = Array.isArray(post.media) ? post.media : [];
  const authorName = post.author?.displayName || post.author?.username || 'Creator';
  const authorUsername = post.author?.username || 'creator';

  const toggleLike = async () => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    const prevLiked = liked;
    setLiked(!prevLiked);
    setLikesCount((c) => (prevLiked ? Math.max(0, c - 1) : c + 1));
    try {
      const res = await apiFetch<{ liked: boolean; likesCount: number }>(`/api/posts/${post.id}/like`, { method: 'POST' });
      setLiked(res.liked);
      setLikesCount(res.likesCount);
    } catch {
      setLiked(prevLiked);
    }
  };

  const toggleSave = async () => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiFetch<{ saved: boolean }>(`/api/posts/${post.id}/save`, { method: 'POST' });
      setSaved(res.saved);
      showToast(res.saved ? 'Saved to bookmarks' : 'Removed from bookmarks', 'info');
    } catch (err: any) {
      showToast(err?.message || 'Could not update bookmark', 'error');
    }
  };

  const handleRepost = async () => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      await apiFetch(`/api/posts/${post.id}/repost`, { method: 'POST', body: JSON.stringify({}) });
      showToast('Reposted to your feed', 'success');
      onUpdated();
    } catch (err: any) {
      showToast(err?.message || 'Could not repost', 'error');
    }
  };

  const handleShare = async () => {
    const shareUrl = `${window.location.origin}/?post=${post.id}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Post link copied to clipboard', 'success');
    } catch {
      showToast('Link ready to share', 'info');
    }
  };

  const loadComments = async () => {
    try {
      const res = await apiFetch<{ comments: CommentItem[] }>(`/api/posts/${post.id}/comments`);
      setComments(Array.isArray(res?.comments) ? res.comments : []);
    } catch (err: any) {
      showToast(err?.message || 'Could not load comments', 'error');
    }
  };

  const handleToggleComments = async () => {
    const next = !commentsOpen;
    setCommentsOpen(next);
    if (next) {
      await loadComments();
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!commentBody.trim()) return;
    try {
      await apiFetch(`/api/posts/${post.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: commentBody.trim(), parentId: replyTo?.id || null }),
      });
      setCommentBody('');
      setReplyTo(null);
      setCommentsCount((c) => c + 1);
      await loadComments();
    } catch (err: any) {
      showToast(err?.message || 'Could not post comment', 'error');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch(`/api/posts/${post.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ caption: editCaption, location: editLocation }),
      });
      setEditing(false);
      showToast('Post updated', 'success');
      onUpdated();
    } catch (err: any) {
      showToast(err?.message || 'Could not update post', 'error');
    }
  };

  const handleDelete = async () => {
    try {
      await apiFetch(`/api/posts/${post.id}`, { method: 'DELETE' });
      showToast('Post deleted', 'info');
      onUpdated();
    } catch (err: any) {
      showToast(err?.message || 'Could not delete post', 'error');
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!reportReason.trim()) return;
    try {
      await apiFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({ targetType: 'post', targetId: post.id, reason: reportReason.trim() }),
      });
      setReportOpen(false);
      setReportReason('');
      setMenuOpen(false);
      showToast('Report submitted to moderation team', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not submit report', 'error');
    }
  };

  const activeMedia = mediaList[mediaIndex];
  const isOwner = user?.id === post.author?.id;

  return (
    <article className="rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3.5">
        <button
          type="button"
          onClick={() => openProfile(authorUsername)}
          className="flex items-center gap-3 text-left min-w-0"
        >
          <Avatar src={post.author?.avatarUrl} name={authorName} size="md" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-display font-semibold truncate">{authorName}</span>
              {post.author?.isVerified && <VerifiedBadge />}
            </div>
            <p className="text-xs text-[#5A5F72] dark:text-[#9699A5] truncate">
              @{authorUsername} · {formatRelativeTime(post.createdAt)}
              {post.location ? ` · ${post.location}` : ''}
            </p>
          </div>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="Post options"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl text-[#9699A5] hover:bg-black/5 dark:hover:bg-white/5"
          >
            <MoreHorizontal className="w-5 h-5" />
          </button>
          {menuOpen && (
            <div className="absolute right-0 mt-1 w-44 rounded-2xl bg-white dark:bg-[#181B22] border border-black/10 dark:border-white/10 shadow-xl py-1.5 z-20">
              {isOwner && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(true);
                      setMenuOpen(false);
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <Pencil className="w-3.5 h-3.5" /> Edit post
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    className="w-full px-3.5 py-2 text-left text-xs text-red-400 flex items-center gap-2 hover:bg-red-500/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete post
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  if (!user) {
                    setAuthModalOpen(true);
                    return;
                  }
                  setMenuOpen(false);
                  setReportOpen(true);
                }}
                className="w-full px-3.5 py-2 text-left text-xs text-amber-400 flex items-center gap-2 hover:bg-amber-500/10"
              >
                <Flag className="w-3.5 h-3.5" /> Report post
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Media Carousel */}
      {mediaList.length > 0 && activeMedia && (
        <div className="relative bg-black aspect-[4/3] sm:aspect-[16/11] overflow-hidden">
          {activeMedia.media_type === 'video' ? (
            <video src={toCloudinaryOptimizedUrl(activeMedia.media_url)} controls playsInline className="w-full h-full object-cover" />
          ) : (
            <img
              src={toCloudinaryOptimizedUrl(activeMedia.media_url, { width: 1400 })}
              alt={post.caption || authorName}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          )}

          {mediaList.length > 1 && (
            <>
              {mediaIndex > 0 && (
                <button
                  type="button"
                  onClick={() => setMediaIndex((i) => i - 1)}
                  aria-label="Previous media"
                  className="absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              )}
              {mediaIndex < mediaList.length - 1 && (
                <button
                  type="button"
                  onClick={() => setMediaIndex((i) => i + 1)}
                  aria-label="Next media"
                  className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              )}
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex gap-1.5 px-2.5 py-1 rounded-full bg-black/50 backdrop-blur-sm">
                {mediaList.map((m, idx) => (
                  <button
                    key={m.id || idx}
                    type="button"
                    onClick={() => setMediaIndex(idx)}
                    aria-label={`Slide ${idx + 1}`}
                    className={`h-1.5 rounded-full transition-all ${idx === mediaIndex ? 'w-5 bg-[#8B5CF6]' : 'w-1.5 bg-white/50'}`}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Repost Card */}
      {post.repostOf && (
        <div className="mx-4 mt-2 rounded-2xl border border-black/10 dark:border-white/10 p-3.5 bg-[#F7F8FC] dark:bg-[#090B10]">
          <p className="text-xs font-semibold text-[#8B5CF6] dark:text-[#B9A5FF] mb-1">
            Reposted from @{post.repostOf.author?.username || 'creator'}
          </p>
          <p className="text-sm">{post.repostOf.caption}</p>
        </div>
      )}

      {/* Caption / Edit Form */}
      <div className="px-4 pt-3.5 pb-2">
        {editing ? (
          <form onSubmit={handleSaveEdit} className="space-y-2.5">
            <textarea
              value={editCaption}
              onChange={(e) => setEditCaption(e.target.value)}
              rows={2}
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 p-2.5 text-sm"
            />
            <input
              type="text"
              value={editLocation}
              onChange={(e) => setEditLocation(e.target.value)}
              placeholder="Location"
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-1.5 text-xs"
            />
            <div className="flex gap-2">
              <button type="submit" className="px-4 py-1.5 rounded-xl bg-[#8B5CF6] text-white text-xs font-medium">
                Save
              </button>
              <button type="button" onClick={() => setEditing(false)} className="px-4 py-1.5 rounded-xl border border-black/10 dark:border-white/10 text-xs">
                Cancel
              </button>
            </div>
          </form>
        ) : (
          post.caption && (
            <p className="text-sm leading-relaxed text-[#090B10] dark:text-white/95">
              <RichCaption text={post.caption} onHashtagClick={onHashtagClick} onMentionClick={openProfile} />
            </p>
          )
        )}
      </div>

      {/* Action Bar */}
      <div className="px-4 py-2.5 flex items-center justify-between border-t border-black/5 dark:border-white/[0.06]">
        <div className="flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={() => void toggleLike()}
            className={`min-h-[40px] px-2.5 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium transition-colors ${
              liked ? 'text-rose-500 bg-rose-500/10' : 'text-[#5A5F72] dark:text-[#9699A5] hover:bg-black/5 dark:hover:bg-white/5'
            }`}
          >
            <Heart className={`w-4 h-4 ${liked ? 'fill-rose-500' : ''}`} />
            <span className="font-mono">{formatCompactCount(likesCount)}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleComments()}
            className="min-h-[40px] px-2.5 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] hover:bg-black/5 dark:hover:bg-white/5"
          >
            <MessageCircle className="w-4 h-4" />
            <span className="font-mono">{formatCompactCount(commentsCount)}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleRepost()}
            className="min-h-[40px] px-2.5 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] hover:bg-black/5 dark:hover:bg-white/5"
          >
            <Repeat2 className="w-4 h-4" />
            <span className="font-mono">{formatCompactCount(post.repostsCount)}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleShare()}
            aria-label="Share post"
            className="min-h-[40px] px-2.5 rounded-xl inline-flex items-center text-[#5A5F72] dark:text-[#9699A5] hover:bg-black/5 dark:hover:bg-white/5"
          >
            <Share2 className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => void toggleSave()}
          aria-label="Bookmark post"
          className={`min-h-[40px] min-w-[40px] rounded-xl inline-flex items-center justify-center transition-colors ${
            saved ? 'text-[#8B5CF6] bg-[#8B5CF6]/15' : 'text-[#5A5F72] dark:text-[#9699A5] hover:bg-black/5 dark:hover:bg-white/5'
          }`}
        >
          <Bookmark className={`w-4 h-4 ${saved ? 'fill-[#8B5CF6]' : ''}`} />
        </button>
      </div>

      {/* Comments Section */}
      {commentsOpen && (
        <div className="px-4 py-3 border-t border-black/5 dark:border-white/[0.06] bg-[#F7F8FC] dark:bg-[#090B10]/60 space-y-3">
          {comments.length === 0 ? (
            <p className="text-xs text-[#9699A5]">No comments yet. Start the conversation.</p>
          ) : (
            <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
              {comments
                .filter((c) => !c.parentId)
                .map((c) => {
                  const replies = comments.filter((r) => r.parentId === c.id);
                  return (
                    <div key={c.id} className="space-y-1.5">
                      <div className="flex items-start gap-2.5">
                        <Avatar src={c.author?.avatarUrl} name={c.author?.displayName || c.author?.username} size="xs" />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => openProfile(c.author?.username || '')}
                              className="font-semibold hover:underline"
                            >
                              @{c.author?.username || 'user'}
                            </button>
                            <span className="text-[#9699A5]">{formatRelativeTime(c.createdAt)}</span>
                          </div>
                          <p className="text-xs mt-0.5 leading-relaxed">{c.body}</p>
                          <button
                            type="button"
                            onClick={() => setReplyTo(c)}
                            className="text-[11px] text-[#8B5CF6] dark:text-[#B9A5FF] mt-0.5 hover:underline"
                          >
                            Reply
                          </button>
                        </div>
                      </div>
                      {replies.map((rep) => (
                        <div key={rep.id} className="ml-8 flex items-start gap-2 pl-3 border-l border-black/10 dark:border-white/10">
                          <Avatar src={rep.author?.avatarUrl} name={rep.author?.displayName || rep.author?.username} size="xs" />
                          <div className="text-xs">
                            <span className="font-semibold">@{rep.author?.username || 'user'}</span>
                            <p className="mt-0.5 text-[#090B10] dark:text-white/90">{rep.body}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}
            </div>
          )}

          {replyTo && (
            <div className="flex items-center justify-between text-xs text-[#B9A5FF] bg-[#8B5CF6]/10 px-3 py-1.5 rounded-lg">
              <span>Replying to @{replyTo.author?.username || 'user'}</span>
              <button type="button" onClick={() => setReplyTo(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <form onSubmit={handleAddComment} className="flex gap-2">
            <input
              type="text"
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
              placeholder={replyTo ? `Reply to @${replyTo.author?.username || 'user'}...` : 'Add a comment...'}
              className="flex-1 rounded-xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 px-3.5 py-2 text-xs focus:outline-none focus:border-[#8B5CF6]"
            />
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#8B5CF6] text-white text-xs font-medium">
              Post
            </button>
          </form>
        </div>
      )}

      {/* Inline Report Modal */}
      {reportOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitReport}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-display font-bold">Report Post</h3>
              <button type="button" onClick={() => setReportOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              rows={3}
              required
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="Describe why you are reporting this post..."
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 p-3 text-xs"
            />
            <button type="submit" className="w-full rounded-xl bg-[#8B5CF6] py-2.5 text-xs font-semibold text-white">
              Submit Report
            </button>
          </form>
        </div>
      )}
    </article>
  );
};

export const FeedView: React.FC<{
  composeOpen: boolean;
  setComposeOpen: (open: boolean) => void;
}> = ({ composeOpen, setComposeOpen }) => {
  const { user, setAuthModalOpen, showToast } = useApp();
  const [feedType, setFeedType] = useState<'for_you' | 'following' | 'suggested'>('for_you');
  const [activeTag, setActiveTag] = useState<string>('');
  const [posts, setPosts] = useState<PostItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Composer state
  const [caption, setCaption] = useState('');
  const [location, setLocation] = useState('');
  const [category, setCategory] = useState('Photography');
  const [files, setFiles] = useState<File[]>([]);
  const [filePreviews, setFilePreviews] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const urls = files.map((f) => URL.createObjectURL(f));
    setFilePreviews(urls);
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [files]);

  const loadFeed = useCallback(
    async (offset = 0, append = false) => {
      if (!append) {
        setLoading(true);
        setLoadError('');
      }
      try {
        const params = new URLSearchParams({
          feed: feedType,
          limit: '8',
          offset: String(offset),
        });
        if (activeTag) params.set('tag', activeTag);
        const res = await apiFetch<{ posts: PostItem[]; hasMore: boolean }>(`/api/posts?${params.toString()}`);
        const incoming = Array.isArray(res?.posts) ? res.posts : [];
        setPosts((prev) => (append ? [...prev, ...incoming] : incoming));
        setHasMore(Boolean(res?.hasMore));
      } catch (err: any) {
        setLoadError(err?.message || 'Unable to reach feed right now.');
      } finally {
        setLoading(false);
      }
    },
    [feedType, activeTag],
  );

  useEffect(() => {
    void loadFeed(0, false);
  }, [loadFeed]);

  const handlePublishPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    setSubmitting(true);
    try {
      const uploadedMedia = [];
      for (const f of files) {
        const up = await uploadMediaFile(f);
        uploadedMedia.push({
          url: up.url,
          type: up.mimeType.startsWith('video/') ? 'video' : 'image',
          filter: 'normal',
        });
      }
      await apiFetch('/api/posts', {
        method: 'POST',
        body: JSON.stringify({
          caption,
          location,
          category,
          media: uploadedMedia,
        }),
      });
      setCaption('');
      setLocation('');
      setFiles([]);
      setComposeOpen(false);
      await loadFeed(0, false);
      showToast('Post published!', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not create post', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Stories Rail wrapped in compact ErrorBoundary */}
      <ErrorBoundary sectionName="Stories" compact>
        <StoriesBar />
      </ErrorBoundary>

      {/* Feed Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10">
          {(
            [
              { id: 'for_you', label: 'For You' },
              { id: 'following', label: 'Following' },
              { id: 'suggested', label: 'Suggested' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFeedType(t.id)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                feedType === t.id
                  ? 'bg-[#8B5CF6] text-white'
                  : 'text-[#5A5F72] dark:text-[#9699A5] hover:text-[#090B10] dark:hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeTag && (
          <button
            type="button"
            onClick={() => setActiveTag('')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8B5CF6] dark:text-[#B9A5FF] hover:underline"
          >
            Filtering #{activeTag} <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Posts List */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2].map((n) => (
            <div key={n} className="h-80 rounded-3xl bg-white dark:bg-[#111318] border border-white/5 animate-pulse" />
          ))}
        </div>
      ) : loadError && posts.length === 0 ? (
        <EmptyState
          icon={<ImagePlus className="w-6 h-6" />}
          title="Could not load feed"
          description={loadError}
          actionLabel="Retry"
          onAction={() => void loadFeed(0, false)}
        />
      ) : posts.length === 0 ? (
        <EmptyState
          icon={<ImagePlus className="w-6 h-6" />}
          title="No posts in this feed yet"
          description={
            feedType === 'following'
              ? 'Follow creators in Explore or switch to For You to see community posts.'
              : 'Share your first photo, video, or thought with Wheel of Words.'
          }
          actionLabel="Create Post"
          onAction={() => (user ? setComposeOpen(true) : setAuthModalOpen(true))}
        />
      ) : (
        <div className="space-y-5">
          {posts.map((post) => (
            <ErrorBoundary key={post.id} sectionName="Post" compact>
              <PostCard
                post={post}
                onUpdated={() => void loadFeed(0, false)}
                onHashtagClick={(tag) => setActiveTag(tag)}
              />
            </ErrorBoundary>
          ))}
          {hasMore && (
            <button
              type="button"
              onClick={() => void loadFeed(posts.length, true)}
              className="w-full py-3 rounded-2xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#111318] text-sm font-medium hover:border-[#8B5CF6] transition-colors"
            >
              Load more posts
            </button>
          )}
        </div>
      )}

      {/* Create Post Modal */}
      {composeOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handlePublishPost}
            className="w-full max-w-lg rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-bold">Create Post</h3>
              <button
                type="button"
                onClick={() => setComposeOpen(false)}
                className="w-9 h-9 rounded-xl hover:bg-white/10 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={4}
              placeholder="Write a caption, add #hashtags or @mentions..."
              className="w-full rounded-2xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 p-3.5 text-sm focus:outline-none focus:border-[#8B5CF6]"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="relative">
                <MapPin className="w-4 h-4 text-[#9699A5] absolute left-3 top-3" />
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Add location"
                  className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 pl-9 pr-3 py-2 text-xs"
                />
              </div>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-2 text-xs"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex flex-col items-center justify-center p-4 rounded-2xl border-2 border-dashed border-[#8B5CF6]/40 hover:border-[#8B5CF6] cursor-pointer transition-colors">
              <ImagePlus className="w-6 h-6 text-[#8B5CF6] mb-1.5" />
              <span className="text-xs font-medium">
                {files.length > 0 ? `${files.length} file(s) selected` : 'Select photos or videos (multi-image supported)'}
              </span>
              <input
                type="file"
                multiple
                accept="image/*,video/*"
                className="hidden"
                onChange={(e) => setFiles(Array.from(e.target.files || []))}
              />
            </label>

            {files.length > 0 && (
              <div className="flex gap-2 overflow-x-auto no-scrollbar">
                {files.map((f, i) => (
                  <div key={i} className="w-20 h-20 rounded-xl overflow-hidden bg-black shrink-0 relative">
                    {f.type.startsWith('video/') ? (
                      <video src={filePreviews[i]} className="w-full h-full object-cover" />
                    ) : (
                      <img src={filePreviews[i]} alt={f.name} className="w-full h-full object-cover" />
                    )}
                  </div>
                ))}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] disabled:opacity-50 py-3 text-sm font-semibold text-white"
            >
              {submitting ? 'Publishing...' : 'Publish Post'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
