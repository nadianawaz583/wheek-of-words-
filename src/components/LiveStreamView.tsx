import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, Heart, Plus, Radio, Send, UserPlus, Video, X } from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { useApp } from '../context/AppContext';
import type { LiveStreamItem } from '../types';
import { Avatar, EmptyState, formatCompactCount } from './DesignSystem';

export const LiveStreamView: React.FC = () => {
  const { user, setAuthModalOpen, wsSend, subscribeWs, showToast } = useApp();
  const [streams, setStreams] = useState<LiveStreamItem[]>([]);
  const [activeStream, setActiveStream] = useState<LiveStreamItem | null>(null);
  const [viewerCount, setViewerCount] = useState(1);
  const [chatMessages, setChatMessages] = useState<any[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [floatingReactions, setFloatingReactions] = useState<{ id: string; emoji: string }[]>([]);

  // Go Live Studio
  const [goLiveOpen, setGoLiveOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('Creative');
  const [isHosting, setIsHosting] = useState(false);
  const [loadError, setLoadError] = useState('');
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    return () => {
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        }
      } catch {
        // ignore
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    };
  }, []);

  const loadStreams = useCallback(async () => {
    setLoadError('');
    try {
      const res = await apiFetch<{ streams: LiveStreamItem[] }>('/api/live');
      setStreams(Array.isArray(res?.streams) ? res.streams : []);
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load live streams.');
    }
  }, []);

  useEffect(() => {
    void loadStreams();
  }, [loadStreams]);

  useEffect(() => {
    if (!activeStream) return;
    wsSend({ type: 'live:join', streamId: activeStream.id });
    apiFetch<{ messages: any[] }>(`/api/live/${activeStream.id}/chat`)
      .then((res) => setChatMessages(res.messages || []))
      .catch(() => {});

    return () => {
      wsSend({ type: 'live:leave', streamId: activeStream.id });
    };
  }, [activeStream?.id, wsSend]);

  useEffect(() => {
    return subscribeWs((evt) => {
      if (!activeStream || evt.streamId !== activeStream.id) return;
      if (evt.type === 'live:viewers') {
        setViewerCount(evt.viewerCount);
      } else if (evt.type === 'live:chat') {
        setChatMessages((prev) => [...prev, evt.message]);
      } else if (evt.type === 'live:reaction') {
        setFloatingReactions((prev) => [...prev.slice(-8), { id: evt.id, emoji: evt.emoji }]);
      } else if (evt.type === 'live:ended') {
        showToast('Live stream ended', 'info');
        setActiveStream(null);
        void loadStreams();
      }
    });
  }, [subscribeWs, activeStream, loadStreams, showToast]);

  const handleStartBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await apiFetch<{ id: string }>('/api/live', {
        method: 'POST',
        body: JSON.stringify({
          title,
          category,
          thumbnailUrl: user.avatarUrl || '/src/assets/images/campfire_twilight_lake_1796320568751.jpg',
        }),
      });

      if (navigator.mediaDevices?.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
          mediaStreamRef.current = stream;
          if (localVideoRef.current) localVideoRef.current.srcObject = stream;
          if (typeof MediaRecorder !== 'undefined') {
            recordedChunksRef.current = [];
            const rec = new MediaRecorder(stream);
            rec.ondataavailable = (ev) => {
              if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
            };
            recorderRef.current = rec;
            rec.start();
          }
        } catch {
          // Audio/video hardware optional
        }
      }

      setGoLiveOpen(false);
      setTitle('');
      setIsHosting(true);
      await loadStreams();
      const liveList = await apiFetch<{ streams: LiveStreamItem[] }>('/api/live');
      const created = (liveList.streams || []).find((s) => s.id === res.id);
      if (created) setActiveStream(created);
      showToast('You are LIVE! Followers notified.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not start broadcast', 'error');
    }
  };

  const handleEndBroadcast = async (saveAsReel: boolean) => {
    if (!activeStream) return;
    let recordingUrl = '';
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          recorderRef.current!.onstop = () => resolve();
          recorderRef.current!.stop();
        });
        if (saveAsReel && recordedChunksRef.current.length > 0) {
          const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
          const up = await uploadMediaFile(blob, `live_replay_${Date.now()}.webm`);
          recordingUrl = up.url;
        }
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;

      await apiFetch(`/api/live/${activeStream.id}/end`, {
        method: 'POST',
        body: JSON.stringify({ saveAsReel, recordingUrl }),
      });
      setIsHosting(false);
      setActiveStream(null);
      await loadStreams();
      showToast(saveAsReel ? 'Stream ended & saved to Shorts!' : 'Stream ended', 'success');
    } catch (err: any) {
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      showToast(err?.message || 'Could not end broadcast cleanly', 'error');
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStream || !chatInput.trim()) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    try {
      await apiFetch(`/api/live/${activeStream.id}/chat`, {
        method: 'POST',
        body: JSON.stringify({ body: chatInput.trim() }),
      });
      setChatInput('');
    } catch (err: any) {
      showToast(err?.message || 'Could not send live chat message', 'error');
    }
  };

  const handleReact = (emoji: string) => {
    if (!activeStream) return;
    wsSend({ type: 'live:reaction', streamId: activeStream.id, emoji });
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-display font-bold">Live Streams</h2>
          <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">Real-time broadcasts, live chat, and creator Q&As</p>
        </div>
        <button
          type="button"
          onClick={() => (user ? setGoLiveOpen(true) : setAuthModalOpen(true))}
          className="px-4 py-2 rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <Radio className="w-4 h-4" /> Go Live
        </button>
      </div>

      {activeStream ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 rounded-3xl bg-white dark:bg-[#111318] border border-white/10 overflow-hidden p-4">
          <div className="lg:col-span-7 relative aspect-[16/10] rounded-2xl overflow-hidden bg-black">
            {isHosting && mediaStreamRef.current ? (
              <video ref={localVideoRef} autoPlay muted playsInline className="w-full h-full object-cover" />
            ) : (
              <img
                src={activeStream.thumbnail_url || '/src/assets/images/campfire_twilight_lake_1796320568751.jpg'}
                alt={activeStream.title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            )}

            {/* Top Stream Status */}
            <div className="absolute top-3 inset-x-3 flex items-center justify-between text-xs text-white">
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-lg bg-[#8B5CF6] font-semibold">LIVE</span>
                <span className="px-2.5 py-1 rounded-lg bg-black/60 font-mono inline-flex items-center gap-1">
                  <Eye className="w-3.5 h-3.5" /> {viewerCount}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {isHosting ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleEndBroadcast(true)}
                      className="px-3 py-1.5 rounded-xl bg-[#8B5CF6] font-medium"
                    >
                      End & Save
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleEndBroadcast(false)}
                      className="px-3 py-1.5 rounded-xl bg-red-600 font-medium"
                    >
                      End
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveStream(null)}
                    className="w-8 h-8 rounded-full bg-black/60 flex items-center justify-center"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Floating Reactions */}
            <div className="absolute right-4 bottom-16 flex flex-col items-end gap-1 pointer-events-none">
              {floatingReactions.map((r) => (
                <span key={r.id} className="text-2xl animate-bounce">
                  {r.emoji}
                </span>
              ))}
            </div>

            <div className="absolute bottom-3 inset-x-3 flex items-center justify-between text-white">
              <div className="flex items-center gap-2.5 bg-black/55 backdrop-blur-sm px-3 py-1.5 rounded-xl">
                <Avatar src={activeStream.host_avatar_url} name={activeStream.host_display_name} size="xs" />
                <div>
                  <p className="text-xs font-semibold">{activeStream.title}</p>
                  <p className="text-[11px] text-white/75">@{activeStream.host_username}</p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {['💜', '🔥', '👏'].map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => handleReact(em)}
                    className="w-9 h-9 rounded-full bg-black/60 hover:bg-[#8B5CF6] flex items-center justify-center text-sm"
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Live Chat Panel */}
          <div className="lg:col-span-5 flex flex-col h-[360px] lg:h-auto border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden bg-[#F7F8FC] dark:bg-[#090B10]">
            <div className="px-4 py-2.5 border-b border-white/10 flex items-center justify-between text-xs font-semibold">
              <span>Live Chat</span>
              {user && (
                <button
                  type="button"
                  onClick={() => showToast('Guest invite link copied for co-host!', 'success')}
                  className="text-[#B9A5FF] inline-flex items-center gap-1 hover:underline"
                >
                  <UserPlus className="w-3.5 h-3.5" /> Invite Guest
                </button>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {chatMessages.length === 0 ? (
                <p className="text-xs text-[#9699A5] text-center py-8">Say hello in the live chat!</p>
              ) : (
                chatMessages.map((m) => (
                  <div key={m.id} className="text-xs flex items-start gap-2">
                    <span className="font-semibold text-[#B9A5FF] shrink-0">@{m.username}</span>
                    <span>{m.body}</span>
                  </div>
                ))
              )}
            </div>
            <form onSubmit={handleSendChat} className="p-2.5 border-t border-white/10 flex gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Chat with stream..."
                className="flex-1 rounded-xl bg-white dark:bg-[#111318] border border-white/10 px-3 py-2 text-xs"
              />
              <button type="submit" className="w-9 h-9 rounded-xl bg-[#8B5CF6] text-white flex items-center justify-center">
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        </div>
      ) : loadError && streams.length === 0 ? (
        <EmptyState
          icon={<Video className="w-6 h-6" />}
          title="Could not load live streams"
          description={loadError}
          actionLabel="Retry"
          onAction={() => void loadStreams()}
        />
      ) : streams.length === 0 ? (
        <EmptyState
          icon={<Video className="w-6 h-6" />}
          title="No active live streams"
          description="Start a live broadcast to connect with your community in real time."
          actionLabel="Start Live Stream"
          onAction={() => (user ? setGoLiveOpen(true) : setAuthModalOpen(true))}
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {streams.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setActiveStream(s)}
              className="rounded-3xl overflow-hidden bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] text-left group"
            >
              <div className="relative aspect-video bg-black">
                {s.thumbnail_url && (
                  <img src={s.thumbnail_url} alt={s.title} referrerPolicy="no-referrer" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                )}
                <div className="absolute top-3 left-3 flex items-center gap-2 text-xs text-white">
                  <span className={`px-2.5 py-0.5 rounded-lg font-semibold ${s.status === 'live' ? 'bg-[#8B5CF6]' : 'bg-black/70'}`}>
                    {s.status === 'live' ? 'LIVE' : 'ENDED'}
                  </span>
                  <span className="px-2 py-0.5 rounded-lg bg-black/60 font-mono">{formatCompactCount(s.viewers_count || s.peak_viewers)} viewers</span>
                </div>
              </div>
              <div className="p-4 flex items-center gap-3">
                <Avatar src={s.host_avatar_url} name={s.host_display_name} size="sm" />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold truncate">{s.title}</h3>
                  <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">
                    @{s.host_username} · {s.category}
                  </p>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Go Live Setup Modal */}
      {goLiveOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleStartBroadcast} className="w-full max-w-md rounded-3xl bg-white dark:bg-[#111318] border border-white/10 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-bold">Start Live Broadcast</h3>
              <button type="button" onClick={() => setGoLiveOpen(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label className="block text-xs text-[#9699A5] mb-1">Stream Title</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Late night editing & Q&A..."
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-[#9699A5] mb-1">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 px-3.5 py-2.5 text-sm"
              >
                {['Creative', 'Photography', 'Cinema', 'Music', 'Travel', 'Tech'].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="w-full rounded-xl bg-[#8B5CF6] py-3 text-sm font-semibold text-white">
              Go Live Now
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
