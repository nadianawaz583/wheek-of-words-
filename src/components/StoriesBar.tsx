import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Eye,
  Heart,
  MessageCircle,
  Music,
  PenTool,
  Plus,
  Send,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { useApp } from '../context/AppContext';
import type { StoryItem, StoryOverlay } from '../types';
import { Avatar, VerifiedBadge, formatRelativeTime } from './DesignSystem';

const STORY_STICKERS = ['✨', '🔥', '💜', '🎬', '🎧', '📍', '🌙', '☕️'];
const MUSIC_TRACKS = [
  'Velvet Horizon — Studio Mix',
  'Quiet Mornings — Lo-Fi',
  'Neon Rain — Synthwave',
  'Lakeside Embers — Ambient',
  'Midnight Pulse — Electronic',
];

export const StoriesBar: React.FC<{ onStoryPosted?: () => void }> = ({ onStoryPosted }) => {
  const { user, setAuthModalOpen, openProfile, showToast } = useApp();
  const [stories, setStories] = useState<StoryItem[]>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);

  // Story Viewer state
  const [replyText, setReplyText] = useState('');
  const [questionAnswer, setQuestionAnswer] = useState('');
  const [showViewers, setShowViewers] = useState(false);
  const [highlightModalOpen, setHighlightModalOpen] = useState(false);
  const [highlightTitle, setHighlightTitle] = useState('');

  // Story Composer state
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [caption, setCaption] = useState('');
  const [musicTitle, setMusicTitle] = useState('');
  const [overlays, setOverlays] = useState<StoryOverlay[]>([]);
  const [textDraft, setTextDraft] = useState('');
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOpt1, setPollOpt1] = useState('');
  const [pollOpt2, setPollOpt2] = useState('');
  const [questionPrompt, setQuestionPrompt] = useState('');
  const [privacy, setPrivacy] = useState<'everyone' | 'close_friends'>('everyone');
  const [drawingMode, setDrawingMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const loadStories = useCallback(async () => {
    try {
      const data = await apiFetch<{ stories: StoryItem[] }>('/api/stories');
      setStories(Array.isArray(data?.stories) ? data.stories : []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadStories();
  }, [loadStories]);

  const activeStory = activeIndex !== null ? stories[activeIndex] || null : null;

  useEffect(() => {
    if (!activeStory || !user) return;
    apiFetch(`/api/stories/${activeStory.id}/view`, { method: 'POST' }).catch(() => {});
  }, [activeStory?.id, user]);

  const handleReact = async (emoji: string) => {
    if (!activeStory) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      await apiFetch(`/api/stories/${activeStory.id}/react`, {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      });
      showToast(`Reacted ${emoji}`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not react to story', 'error');
    }
  };

  const handleVotePoll = async (optionIndex: number) => {
    if (!activeStory) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      await apiFetch(`/api/stories/${activeStory.id}/poll`, {
        method: 'POST',
        body: JSON.stringify({ optionIndex }),
      });
      await loadStories();
    } catch (err: any) {
      showToast(err?.message || 'Could not record vote', 'error');
    }
  };

  const handleAnswerQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStory || !questionAnswer.trim()) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      await apiFetch(`/api/stories/${activeStory.id}/question`, {
        method: 'POST',
        body: JSON.stringify({ answer: questionAnswer.trim() }),
      });
      setQuestionAnswer('');
      showToast('Answer submitted!', 'success');
      await loadStories();
    } catch (err: any) {
      showToast(err?.message || 'Could not submit answer', 'error');
    }
  };

  const handleReplyStory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStory || !replyText.trim()) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const conv = await apiFetch<{ conversation: { id: string } }>('/api/conversations/direct', {
        method: 'POST',
        body: JSON.stringify({ peerId: activeStory.author.id }),
      });
      await apiFetch(`/api/conversations/${conv.conversation.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          body: `Replied to story: "${replyText.trim()}"`,
          messageType: 'text',
        }),
      });
      setReplyText('');
      showToast(`Reply sent to @${activeStory.author?.username || 'creator'}`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not send story reply', 'error');
    }
  };

  const handleSaveHighlight = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStory || !user) return;
    const cleanTitle = highlightTitle.trim() || (activeStory.caption || '').slice(0, 20) || 'Highlights';
    try {
      await apiFetch('/api/highlights', {
        method: 'POST',
        body: JSON.stringify({ title: cleanTitle, coverUrl: activeStory.mediaUrl, storyIds: [activeStory.id] }),
      });
      setHighlightModalOpen(false);
      setHighlightTitle('');
      showToast('Added to profile Story Highlights!', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not save highlight', 'error');
    }
  };

  const handleSelectFile = (f: File | null) => {
    if (!f) return;
    setFile(f);
    setPreviewUrl(URL.createObjectURL(f));
  };

  const handleCanvasDraw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingMode || !drawCanvasRef.current) return;
    const canvas = drawCanvasRef.current;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (e.type === 'pointerdown') {
      isDrawingRef.current = true;
      ctx.beginPath();
      ctx.moveTo(x, y);
    } else if (e.type === 'pointermove' && isDrawingRef.current) {
      ctx.strokeStyle = '#B9A5FF';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.lineTo(x, y);
      ctx.stroke();
    } else {
      isDrawingRef.current = false;
    }
  };

  const handlePublishStory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!file) {
      showToast('Select a photo or video for your story.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const uploaded = await uploadMediaFile(file);
      await apiFetch('/api/stories', {
        method: 'POST',
        body: JSON.stringify({
          mediaUrl: uploaded.url,
          mediaType: uploaded.mimeType.startsWith('video/') ? 'video' : 'image',
          caption,
          musicTitle,
          overlays,
          pollQuestion,
          pollOptions: pollQuestion && pollOpt1 && pollOpt2 ? [pollOpt1, pollOpt2] : [],
          questionPrompt,
          privacy,
        }),
      });
      setComposerOpen(false);
      setFile(null);
      setPreviewUrl('');
      setCaption('');
      setOverlays([]);
      setPollQuestion('');
      setQuestionPrompt('');
      await loadStories();
      onStoryPosted?.();
      showToast('Story published for 24 hours!', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to publish story', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="flex items-center gap-4 overflow-x-auto no-scrollbar py-2 px-1">
        <button
          type="button"
          onClick={() => (user ? setComposerOpen(true) : setAuthModalOpen(true))}
          className="flex flex-col items-center gap-1.5 shrink-0 group"
        >
          <div className="w-16 h-16 rounded-full border-2 border-dashed border-[#8B5CF6]/60 bg-[#111318] flex items-center justify-center text-white group-hover:border-[#8B5CF6] transition-colors">
            <Plus className="w-6 h-6 text-[#B9A5FF]" />
          </div>
          <span className="text-xs text-[#5A5F72] dark:text-[#9699A5] font-medium">Add Story</span>
        </button>

        {stories.map((story, idx) => (
          <button
            key={story.id}
            type="button"
            onClick={() => {
              setActiveIndex(idx);
              setShowViewers(false);
            }}
            className="flex flex-col items-center gap-1.5 shrink-0 group"
          >
            <Avatar
              src={story.author?.avatarUrl || story.mediaUrl}
              name={story.author?.displayName || story.author?.username || 'Creator'}
              size="lg"
              ring={!story.viewed}
            />
            <span className="text-xs max-w-[70px] truncate text-[#090B10] dark:text-white/90">
              {(story.author?.displayName || story.author?.username || 'Creator').split(' ')[0]}
            </span>
          </button>
        ))}
      </div>

      {/* Full-Screen Story Viewer */}
      {activeStory && activeIndex !== null && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-0 sm:p-4">
          <div className="relative w-full h-full sm:h-[86vh] sm:max-w-[420px] sm:rounded-3xl overflow-hidden bg-[#111318] flex flex-col">
            {/* Progress Bars */}
            <div className="absolute top-0 inset-x-0 z-20 p-3 bg-gradient-to-b from-black/80 to-transparent">
              <div className="flex gap-1 mb-3">
                {stories.map((s, i) => (
                  <div key={s.id} className="h-1 flex-1 rounded-full bg-white/25 overflow-hidden">
                    <div className={`h-full rounded-full ${i <= activeIndex ? 'bg-white w-full' : 'w-0'}`} />
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const uname = activeStory.author?.username;
                    setActiveIndex(null);
                    if (uname) openProfile(uname);
                  }}
                  className="flex items-center gap-2.5 text-left"
                >
                  <Avatar
                    src={activeStory.author?.avatarUrl || ''}
                    name={activeStory.author?.displayName || activeStory.author?.username || 'Creator'}
                    size="sm"
                  />
                  <div>
                    <div className="flex items-center gap-1 text-sm font-semibold text-white">
                      {activeStory.author?.displayName || activeStory.author?.username || 'Creator'}
                      {activeStory.author?.isVerified && <VerifiedBadge />}
                    </div>
                    <p className="text-[11px] text-white/70">
                      {formatRelativeTime(activeStory.createdAt)} · {activeStory.privacy === 'close_friends' ? 'Close Friends' : 'Public'}
                    </p>
                  </div>
                </button>

                <div className="flex items-center gap-1">
                  {user?.id && user.id === activeStory.author?.id && (
                    <button
                      type="button"
                      onClick={() => {
                        setHighlightTitle((activeStory.caption || '').slice(0, 20) || 'Highlights');
                        setHighlightModalOpen(true);
                      }}
                      title="Save to Highlights"
                      className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-full bg-white/10 text-white hover:bg-[#8B5CF6]"
                    >
                      <Bookmark className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setHighlightModalOpen(false);
                      setActiveIndex(null);
                    }}
                    className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-full bg-white/10 text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              {activeStory.musicTitle && (
                <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-[#B9A5FF]">
                  <Music className="w-3 h-3" />
                  {activeStory.musicTitle}
                </div>
              )}
            </div>

            {/* Media Canvas */}
            <div className="relative flex-1 bg-black flex items-center justify-center">
              {activeStory.mediaType === 'video' ? (
                <video src={activeStory.mediaUrl} autoPlay loop playsInline controls className="w-full h-full object-cover" />
              ) : (
                <img
                  src={activeStory.mediaUrl}
                  alt={activeStory.caption || 'Story'}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              )}

              {/* Story Overlays */}
              {(activeStory.overlays || []).map((ov) => (
                <div
                  key={ov.id}
                  style={{ left: `${ov.x}%`, top: `${ov.y}%`, color: ov.color || '#FFFFFF' }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 px-3 py-1 rounded-xl bg-black/50 backdrop-blur-sm text-sm font-semibold pointer-events-none"
                >
                  {ov.content}
                </div>
              ))}

              {/* Tap Nav Buttons */}
              <button
                type="button"
                aria-label="Previous story"
                onClick={() => setActiveIndex(activeIndex > 0 ? activeIndex - 1 : null)}
                className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/40 text-white flex items-center justify-center hover:bg-black/70"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                type="button"
                aria-label="Next story"
                onClick={() => setActiveIndex(activeIndex < stories.length - 1 ? activeIndex + 1 : null)}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/40 text-white flex items-center justify-center hover:bg-black/70"
              >
                <ChevronRight className="w-5 h-5" />
              </button>

              {/* Interactive Poll or Question */}
              {(activeStory.pollQuestion || activeStory.questionPrompt) && (
                <div className="absolute inset-x-4 bottom-28 z-20 space-y-2.5">
                  {activeStory.pollQuestion && (
                    <div className="rounded-2xl bg-[#111318]/90 backdrop-blur-md border border-white/15 p-3.5 text-white">
                      <p className="text-xs font-semibold mb-2">{activeStory.pollQuestion}</p>
                      <div className="space-y-1.5">
                        {(activeStory.pollOptions || []).map((opt, oIdx) => {
                          const counts = activeStory.pollCounts || [];
                          const totalVotes = counts.reduce((a, b) => a + b, 0);
                          const count = counts[oIdx] || 0;
                          const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
                          return (
                            <button
                              key={oIdx}
                              type="button"
                              onClick={() => void handleVotePoll(oIdx)}
                              className={`w-full relative overflow-hidden rounded-xl border px-3 py-2 text-left text-xs flex items-center justify-between ${
                                activeStory.myVote === oIdx ? 'border-[#8B5CF6] bg-[#8B5CF6]/20' : 'border-white/15 bg-white/5'
                              }`}
                            >
                              <span>{opt}</span>
                              <span className="font-mono text-[11px] text-[#B9A5FF]">{pct}% ({count})</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {activeStory.questionPrompt && (
                    <form
                      onSubmit={handleAnswerQuestion}
                      className="rounded-2xl bg-[#111318]/90 backdrop-blur-md border border-white/15 p-3.5 text-white"
                    >
                      <p className="text-xs font-semibold mb-2">{activeStory.questionPrompt}</p>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={questionAnswer}
                          onChange={(e) => setQuestionAnswer(e.target.value)}
                          placeholder="Write your response..."
                          className="flex-1 rounded-xl bg-black/50 border border-white/15 px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#8B5CF6]"
                        />
                        <button type="submit" className="px-3 py-1.5 rounded-xl bg-[#8B5CF6] text-xs font-medium">
                          Send
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>

            {/* Caption & Reply Footer */}
            <div className="p-3.5 bg-gradient-to-t from-black via-black/90 to-transparent space-y-2.5 z-20">
              {activeStory.caption && <p className="text-xs text-white/90">{activeStory.caption}</p>}

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {['💜', '🔥', '👏', '😍'].map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => void handleReact(emoji)}
                      className="w-8 h-8 rounded-full bg-white/10 hover:bg-[#8B5CF6]/40 text-sm flex items-center justify-center transition-transform active:scale-110"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setShowViewers((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs text-white/80 hover:text-white"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span className="font-mono">{activeStory.viewersCount}</span>
                </button>
              </div>

              <form onSubmit={handleReplyStory} className="flex items-center gap-2">
                <input
                  type="text"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder={`Reply to @${activeStory.author?.username || 'creator'}...`}
                  className="flex-1 rounded-full bg-white/10 border border-white/15 px-4 py-2 text-xs text-white placeholder:text-white/50 focus:outline-none focus:border-[#8B5CF6]"
                />
                <button
                  type="submit"
                  className="w-9 h-9 rounded-full bg-[#8B5CF6] text-white flex items-center justify-center"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>

              {showViewers && user?.id && user.id === activeStory.author?.id && (
                <div className="rounded-xl bg-[#181B22] border border-white/10 p-3 max-h-36 overflow-y-auto">
                  <p className="text-xs font-semibold text-white mb-2">Viewers ({(activeStory.viewers || []).length})</p>
                  {(activeStory.viewers || []).length === 0 ? (
                    <p className="text-xs text-[#9699A5]">No viewers yet.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {(activeStory.viewers || []).map((v) => (
                        <div key={v.id} className="flex items-center gap-2 text-xs text-white">
                          <Avatar src={v.avatar_url} name={v.display_name || v.username} size="xs" />
                          <span>@{v.username}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Save Story to Highlights Modal */}
      {highlightModalOpen && activeStory && (
        <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveHighlight}
            className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-display font-bold">Save to Highlights</h3>
              <button type="button" onClick={() => setHighlightModalOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              required
              maxLength={40}
              value={highlightTitle}
              onChange={(e) => setHighlightTitle(e.target.value)}
              placeholder="Highlight collection name..."
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setHighlightModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-black/10 dark:border-white/10 text-xs"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-[#8B5CF6] text-white text-xs font-semibold">
                Save Highlight
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Story Composer Modal */}
      {composerOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handlePublishStory}
            className="w-full max-w-lg rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-bold">Create Story</h3>
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="w-9 h-9 rounded-xl hover:bg-white/10 flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {previewUrl ? (
              <div className="relative rounded-2xl overflow-hidden bg-black aspect-[9/14] max-h-72 mx-auto">
                {file?.type.startsWith('video/') ? (
                  <video src={previewUrl} controls className="w-full h-full object-cover" />
                ) : (
                  <img src={previewUrl} alt="Story preview" className="w-full h-full object-cover" />
                )}
                <canvas
                  ref={drawCanvasRef}
                  width={360}
                  height={560}
                  onPointerDown={handleCanvasDraw}
                  onPointerMove={handleCanvasDraw}
                  onPointerUp={handleCanvasDraw}
                  className={`absolute inset-0 w-full h-full ${drawingMode ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'}`}
                />
                {overlays.map((ov) => (
                  <span
                    key={ov.id}
                    style={{ left: `${ov.x}%`, top: `${ov.y}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 px-2.5 py-1 rounded-lg bg-black/60 text-white text-xs font-semibold"
                  >
                    {ov.content}
                  </span>
                ))}
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center h-44 rounded-2xl border-2 border-dashed border-[#8B5CF6]/40 cursor-pointer hover:border-[#8B5CF6] transition-colors">
                <Sparkles className="w-7 h-7 text-[#8B5CF6] mb-2" />
                <span className="text-sm font-medium">Upload photo or short video</span>
                <span className="text-xs text-[#9699A5] mt-1">Expires automatically after 24 hours</span>
                <input
                  type="file"
                  accept="image/*,video/*"
                  className="hidden"
                  onChange={(e) => handleSelectFile(e.target.files?.[0] || null)}
                />
              </label>
            )}

            {/* Creative Tools: Text overlay, Stickers, Draw */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 flex-1">
                <input
                  type="text"
                  value={textDraft}
                  onChange={(e) => setTextDraft(e.target.value)}
                  placeholder="Add text overlay..."
                  className="flex-1 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-2 text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!textDraft.trim()) return;
                    setOverlays((prev) => [
                      ...prev,
                      { id: String(Date.now()), type: 'text', content: textDraft.trim(), x: 50, y: 25 + prev.length * 14 },
                    ]);
                    setTextDraft('');
                  }}
                  className="px-3 py-2 rounded-xl bg-[#8B5CF6] text-white text-xs font-medium"
                >
                  Add Text
                </button>
              </div>
              <button
                type="button"
                onClick={() => setDrawingMode((d) => !d)}
                className={`px-3 py-2 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 ${
                  drawingMode ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#B9A5FF]' : 'border-black/10 dark:border-white/10'
                }`}
              >
                <PenTool className="w-3.5 h-3.5" />
                Draw
              </button>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {STORY_STICKERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() =>
                    setOverlays((prev) => [
                      ...prev,
                      { id: String(Date.now() + Math.random()), type: 'sticker', content: s, x: 25 + (prev.length * 15) % 60, y: 65 },
                    ])
                  }
                  className="w-8 h-8 rounded-lg bg-[#F0F2F8] dark:bg-[#090B10] flex items-center justify-center text-base hover:scale-110 transition-transform"
                >
                  {s}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <select
                value={musicTitle}
                onChange={(e) => setMusicTitle(e.target.value)}
                className="rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-2 text-xs"
              >
                <option value="">No background music</option>
                {MUSIC_TRACKS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>

              <select
                value={privacy}
                onChange={(e) => setPrivacy(e.target.value as 'everyone' | 'close_friends')}
                className="rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-2 text-xs"
              >
                <option value="everyone">Share with Everyone</option>
                <option value="close_friends">Close Friends Only</option>
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                value={pollQuestion}
                onChange={(e) => setPollQuestion(e.target.value)}
                placeholder="Optional poll question"
                className="rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-2 text-xs"
              />
              <input
                type="text"
                value={questionPrompt}
                onChange={(e) => setQuestionPrompt(e.target.value)}
                placeholder="Optional Q&A prompt"
                className="rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-2 text-xs"
              />
            </div>

            {pollQuestion && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={pollOpt1}
                  onChange={(e) => setPollOpt1(e.target.value)}
                  placeholder="Poll Option 1"
                  className="rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={pollOpt2}
                  onChange={(e) => setPollOpt2(e.target.value)}
                  placeholder="Poll Option 2"
                  className="rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3 py-2 text-xs"
                />
              </div>
            )}

            <input
              type="text"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="Write a story caption..."
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm"
            />

            <button
              type="submit"
              disabled={submitting || !file}
              className="w-full rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] disabled:opacity-50 py-3 text-sm font-semibold text-white"
            >
              {submitting ? 'Publishing...' : 'Share Story'}
            </button>
          </form>
        </div>
      )}
    </>
  );
};
