import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  BellOff,
  CheckCheck,
  Clock,
  Edit3,
  FileText,
  Forward,
  Image,
  Mic,
  Paperclip,
  Phone,
  Pin,
  Plus,
  Reply,
  Search,
  Send,
  Smile,
  Square,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { useApp } from '../context/AppContext';
import type { ChatMessageItem, ConversationItem } from '../types';
import { Avatar, EmptyState, formatRelativeTime } from './DesignSystem';

const QUICK_EMOJIS = ['❤️', '😂', '🔥', '💜', '👏', '😮'];
const STICKER_PACK = ['✨ Spark', '🎬 Action', '💜 Vibes', '☕️ Coffee', '🔥 Fire'];

export const MessagingView: React.FC = () => {
  const { user, activeConversationId, openConversation, setAuthModalOpen, onlineUsers, subscribeWs, wsSend, startCall, showToast } =
    useApp();

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [filter, setFilter] = useState<'all' | 'requests' | 'archived'>('all');
  const [chatSearch, setChatSearch] = useState('');
  const [msgSearch, setMsgSearch] = useState('');
  const [loadError, setLoadError] = useState('');

  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [typingUsers, setTypingUsers] = useState<Record<string, string>>({});
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessageItem | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessageItem | null>(null);
  const [forwardMsg, setForwardMsg] = useState<ChatMessageItem | null>(null);
  const [showStickers, setShowStickers] = useState(false);

  // Voice Note recording
  const [recordingVoice, setRecordingVoice] = useState(false);
  const voiceRecRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);

  // New Chat / Group modal
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [groupMode, setGroupMode] = useState(false);
  const [groupTitle, setGroupTitle] = useState('');
  const [allProfiles, setAllProfiles] = useState<any[]>([]);
  const [selectedPeers, setSelectedPeers] = useState<string[]>([]);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      try {
        if (voiceRecRef.current && voiceRecRef.current.state !== 'inactive') {
          voiceRecRef.current.stop();
        }
      } catch {
        // ignore cleanup stop errors
      }
      voiceStreamRef.current?.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    };
  }, []);

  const loadConversations = useCallback(async () => {
    if (!user) return;
    setLoadError('');
    try {
      const res = await apiFetch<{ conversations: ConversationItem[] }>('/api/conversations');
      const list = Array.isArray(res?.conversations) ? res.conversations : [];
      setConversations(list);
      if (!activeConversationId && list.length > 0) {
        openConversation(list[0].id);
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load conversations.');
    }
  }, [user, activeConversationId, openConversation]);

  const loadMessages = useCallback(async () => {
    if (!user || !activeConversationId) return;
    try {
      const res = await apiFetch<{ messages: ChatMessageItem[] }>(
        `/api/conversations/${activeConversationId}/messages${msgSearch ? `?q=${encodeURIComponent(msgSearch)}` : ''}`,
      );
      setMessages(Array.isArray(res?.messages) ? res.messages : []);
      window.setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 80);
    } catch (err: any) {
      showToast(err?.message || 'Could not load messages', 'error');
    }
  }, [user, activeConversationId, msgSearch, showToast]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    return subscribeWs((evt) => {
      if (evt.type === 'chat:message' && evt.message) {
        if (evt.conversationId === activeConversationId) {
          setMessages((prev) => (prev.some((m) => m.id === evt.message.id) ? prev : [...prev, evt.message]));
          window.setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 60);
        }
        void loadConversations();
      } else if (evt.type === 'chat:reaction') {
        setMessages((prev) => prev.map((m) => (m.id === evt.messageId ? { ...m, reactions: evt.reactions } : m)));
      } else if (evt.type === 'chat:message_updated') {
        setMessages((prev) => prev.map((m) => (m.id === evt.messageId ? { ...m, body: evt.body, isEdited: true } : m)));
      } else if (evt.type === 'chat:message_deleted') {
        setMessages((prev) =>
          prev.map((m) => (m.id === evt.messageId ? { ...m, isDeleted: true, body: 'This message was deleted' } : m)),
        );
      } else if (evt.type === 'typing:start' && evt.conversationId === activeConversationId) {
        setTypingUsers((prev) => ({ ...prev, [evt.userId]: evt.username }));
      } else if (evt.type === 'typing:stop' && evt.conversationId === activeConversationId) {
        setTypingUsers((prev) => {
          const copy = { ...prev };
          delete copy[evt.userId];
          return copy;
        });
      }
    });
  }, [subscribeWs, activeConversationId, loadConversations]);

  if (!user) {
    return (
      <EmptyState
        icon={<Users className="w-6 h-6" />}
        title="Sign in to access Real-Time Messaging"
        description="Send instant messages, voice notes, group chats, and start audio or video calls."
        actionLabel="Sign In / Register"
        onAction={() => setAuthModalOpen(true)}
      />
    );
  }

  const activeConv = conversations.find((c) => c.id === activeConversationId) || null;

  const filteredConvs = conversations.filter((c) => {
    if (filter === 'archived') return c.isArchived;
    if (filter === 'requests') return c.isRequest && !c.isArchived;
    if (!c.isArchived && !c.isRequest) {
      return !chatSearch || c.title.toLowerCase().includes(chatSearch.toLowerCase());
    }
    return false;
  });

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConv || !body.trim()) return;

    try {
      if (editingMsg) {
        await apiFetch(`/api/messages/${editingMsg.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ body: body.trim() }),
        });
        setEditingMsg(null);
        setBody('');
        return;
      }

      await apiFetch(`/api/conversations/${activeConv.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          body: body.trim(),
          messageType: 'text',
          replyToId: replyTo?.id || null,
        }),
      });
      wsSend({ type: 'typing:stop', conversationId: activeConv.id });
      setBody('');
      setReplyTo(null);
    } catch (err: any) {
      showToast(err?.message || 'Could not send message', 'error');
    }
  };

  const handleAttachFile = async (file: File | null) => {
    if (!file || !activeConv) return;
    try {
      const uploaded = await uploadMediaFile(file);
      const msgType = uploaded.mimeType.startsWith('image/')
        ? 'image'
        : uploaded.mimeType.startsWith('video/')
          ? 'video'
          : 'document';
      await apiFetch(`/api/conversations/${activeConv.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          body: file.name,
          messageType: msgType,
          attachments: [{ fileUrl: uploaded.url, fileName: uploaded.fileName, mimeType: uploaded.mimeType, sizeBytes: uploaded.sizeBytes }],
        }),
      });
    } catch (err: any) {
      showToast(err?.message || 'Could not upload attachment', 'error');
    }
  };

  const handleToggleVoiceNote = async () => {
    if (!activeConv) return;
    if (recordingVoice && voiceRecRef.current) {
      voiceRecRef.current.stop();
      setRecordingVoice(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast('Voice recording is not supported in this browser.', 'error');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) voiceChunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        voiceStreamRef.current = null;
        try {
          const blob = new Blob(voiceChunksRef.current, { type: 'audio/webm' });
          const uploaded = await uploadMediaFile(blob, `voice_${Date.now()}.webm`);
          await apiFetch(`/api/conversations/${activeConv.id}/messages`, {
            method: 'POST',
            body: JSON.stringify({
              body: 'Voice note',
              messageType: 'voice',
              attachments: [{ fileUrl: uploaded.url, fileName: 'Voice Note', mimeType: 'audio/webm', sizeBytes: uploaded.sizeBytes }],
            }),
          });
        } catch (err: any) {
          showToast(err?.message || 'Could not send voice note', 'error');
        }
      };
      voiceRecRef.current = rec;
      rec.start();
      setRecordingVoice(true);
    } catch {
      showToast('Microphone permission is required for voice notes.', 'error');
    }
  };

  const handleOpenNewChat = async () => {
    setNewChatOpen(true);
    try {
      const res = await apiFetch<{ profiles: any[] }>('/api/profiles');
      setAllProfiles((Array.isArray(res?.profiles) ? res.profiles : []).filter((p) => p.id !== user.id));
    } catch (err: any) {
      showToast(err?.message || 'Could not load contacts', 'error');
    }
  };

  const handleCreateConversation = async () => {
    if (selectedPeers.length === 0) return;
    try {
      if (groupMode) {
        const res = await apiFetch<{ conversation: ConversationItem }>('/api/conversations/group', {
          method: 'POST',
          body: JSON.stringify({ title: groupTitle || 'Creator Circle', memberIds: selectedPeers }),
        });
        await loadConversations();
        openConversation(res.conversation.id);
      } else {
        const res = await apiFetch<{ conversation: ConversationItem }>('/api/conversations/direct', {
          method: 'POST',
          body: JSON.stringify({ peerId: selectedPeers[0] }),
        });
        await loadConversations();
        openConversation(res.conversation.id);
      }
      setNewChatOpen(false);
      setSelectedPeers([]);
      setGroupTitle('');
    } catch (err: any) {
      showToast(err?.message || 'Could not start conversation', 'error');
    }
  };

  const handleConvSetting = async (patch: Record<string, unknown>) => {
    if (!activeConv) return;
    try {
      await apiFetch(`/api/conversations/${activeConv.id}/settings`, {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      await loadConversations();
    } catch (err: any) {
      showToast(err?.message || 'Could not update chat settings', 'error');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] overflow-hidden min-h-[74vh] max-h-[82vh]">
      {/* Left Conversations List */}
      <div className={`lg:col-span-4 border-r border-black/10 dark:border-white/[0.08] flex flex-col ${activeConv ? 'hidden lg:flex' : 'flex'}`}>
        <div className="p-4 border-b border-black/10 dark:border-white/[0.08] space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-display font-bold">Messages</h2>
            <button
              type="button"
              onClick={() => void handleOpenNewChat()}
              className="px-3 py-1.5 rounded-xl bg-[#8B5CF6] text-white text-xs font-medium inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> New
            </button>
          </div>
          <div className="relative">
            <Search className="w-4 h-4 text-[#9699A5] absolute left-3 top-2.5" />
            <input
              type="text"
              value={chatSearch}
              onChange={(e) => setChatSearch(e.target.value)}
              placeholder="Search chats..."
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 pl-9 pr-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] text-xs">
            {(['all', 'requests', 'archived'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`py-1.5 rounded-lg capitalize font-medium ${
                  filter === tab ? 'bg-[#8B5CF6] text-white' : 'text-[#9699A5]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-black/5 dark:divide-white/5">
          {loadError && filteredConvs.length === 0 ? (
            <div className="p-6 text-center space-y-2 text-xs text-[#9699A5]">
              <p>{loadError}</p>
              <button
                type="button"
                onClick={() => void loadConversations()}
                className="px-3 py-1.5 rounded-lg bg-[#8B5CF6] text-white font-medium"
              >
                Retry
              </button>
            </div>
          ) : filteredConvs.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#9699A5]">
              No conversations here yet. Click <strong>New</strong> to start chatting.
            </div>
          ) : (
            filteredConvs.map((c) => {
              const peerOnline = c.peer ? onlineUsers.has(c.peer.id) : false;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => openConversation(c.id)}
                  className={`w-full p-3.5 flex items-center gap-3 text-left transition-colors ${
                    c.id === activeConv?.id ? 'bg-[#8B5CF6]/15' : 'hover:bg-black/5 dark:hover:bg-white/5'
                  }`}
                >
                  <Avatar src={c.avatarUrl} name={c.title} size="md" online={peerOnline} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold truncate flex items-center gap-1">
                        {c.isPinned && <Pin className="w-3 h-3 text-[#8B5CF6]" />}
                        {c.title}
                      </span>
                      {c.lastMessage && (
                        <span className="text-[11px] text-[#9699A5] font-mono shrink-0">{formatRelativeTime(c.lastMessage.createdAt)}</span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-0.5">
                      <p className="text-xs text-[#5A5F72] dark:text-[#9699A5] truncate">
                        {c.lastMessage ? c.lastMessage.body : 'Start the conversation'}
                      </p>
                      {c.unreadCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#8B5CF6] text-white text-[10px] font-mono">
                          {c.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Active Thread */}
      <div className={`lg:col-span-8 flex flex-col ${activeConv ? 'flex' : 'hidden lg:flex'}`}>
        {!activeConv ? (
          <div className="flex-1 flex items-center justify-center p-8 text-center text-sm text-[#9699A5]">
            Select a conversation or start a new chat.
          </div>
        ) : (
          <>
            {/* Thread Header */}
            <div className="px-4 py-3 border-b border-black/10 dark:border-white/[0.08] flex items-center justify-between gap-2">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => openConversation('')}
                  className="lg:hidden px-2 py-1 rounded-lg bg-white/10 text-xs"
                >
                  Back
                </button>
                <Avatar
                  src={activeConv.avatarUrl}
                  name={activeConv.title}
                  size="sm"
                  online={activeConv.peer ? onlineUsers.has(activeConv.peer.id) : false}
                />
                <div className="min-w-0">
                  <h3 className="text-sm font-display font-bold truncate">{activeConv.title}</h3>
                  <p className="text-[11px] text-[#9699A5] truncate">
                    {activeConv.isGroup
                      ? `${(activeConv.members || []).length} members`
                      : activeConv.peer && onlineUsers.has(activeConv.peer.id)
                        ? 'Online now'
                        : activeConv.peer?.lastSeenAt
                          ? `Last seen ${formatRelativeTime(activeConv.peer.lastSeenAt)} ago`
                          : 'Offline'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1">
                {activeConv.peer && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        startCall({
                          userId: activeConv.peer!.id,
                          displayName: activeConv.peer!.displayName,
                          avatarUrl: activeConv.peer!.avatarUrl,
                          callType: 'audio',
                          conversationId: activeConv.id,
                        })
                      }
                      title="Audio call"
                      className="w-9 h-9 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center text-[#B9A5FF]"
                    >
                      <Phone className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        startCall({
                          userId: activeConv.peer!.id,
                          displayName: activeConv.peer!.displayName,
                          avatarUrl: activeConv.peer!.avatarUrl,
                          callType: 'video',
                          conversationId: activeConv.id,
                        })
                      }
                      title="Video call"
                      className="w-9 h-9 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center text-[#B9A5FF]"
                    >
                      <Video className="w-4 h-4" />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => void handleConvSetting({ isPinned: !activeConv.isPinned })}
                  title="Pin chat"
                  className={`w-9 h-9 rounded-xl flex items-center justify-center ${activeConv.isPinned ? 'text-[#8B5CF6]' : 'text-[#9699A5]'}`}
                >
                  <Pin className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleConvSetting({ isMuted: !activeConv.isMuted })}
                  title="Mute notifications"
                  className={`w-9 h-9 rounded-xl flex items-center justify-center ${activeConv.isMuted ? 'text-amber-400' : 'text-[#9699A5]'}`}
                >
                  <BellOff className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleConvSetting({ isArchived: !activeConv.isArchived })}
                  title="Archive chat"
                  className="w-9 h-9 rounded-xl flex items-center justify-center text-[#9699A5]"
                >
                  <Archive className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleConvSetting({
                      disappearingSeconds: activeConv.disappearingSeconds > 0 ? 0 : 86400,
                    })
                  }
                  title="Toggle 24h disappearing messages"
                  className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                    activeConv.disappearingSeconds > 0 ? 'text-[#8B5CF6]' : 'text-[#9699A5]'
                  }`}
                >
                  <Clock className="w-4 h-4" />
                </button>
              </div>
            </div>

            {activeConv.isRequest && (
              <div className="px-4 py-2 bg-[#8B5CF6]/15 flex items-center justify-between text-xs">
                <span>Message request — Accept to move to your inbox.</span>
                <button
                  type="button"
                  onClick={() => void handleConvSetting({ acceptRequest: true })}
                  className="px-3 py-1 rounded-lg bg-[#8B5CF6] text-white font-medium"
                >
                  Accept
                </button>
              </div>
            )}

            {/* In-chat Search Bar */}
            <div className="px-4 py-2 border-b border-black/5 dark:border-white/5 flex items-center gap-2">
              <Search className="w-3.5 h-3.5 text-[#9699A5]" />
              <input
                type="text"
                value={msgSearch}
                onChange={(e) => setMsgSearch(e.target.value)}
                placeholder="Search messages in this conversation..."
                className="flex-1 bg-transparent text-xs focus:outline-none"
              />
              {activeConv.disappearingSeconds > 0 && (
                <span className="text-[11px] text-[#B9A5FF]">24h Disappearing On</span>
              )}
            </div>

            {/* Messages Timeline */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {messages.map((m) => {
                const mine = m.senderId === user.id;
                return (
                  <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                    <div
                      className={`group relative max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm ${
                        mine ? 'bg-[#8B5CF6] text-white' : 'bg-[#F0F2F8] dark:bg-[#181B22] text-[#090B10] dark:text-white'
                      }`}
                    >
                      {!mine && activeConv.isGroup && (
                        <p className="text-[11px] font-semibold text-[#B9A5FF] mb-1">@{m.sender?.username || 'member'}</p>
                      )}
                      {m.replyTo && (
                        <div className="mb-1.5 rounded-lg bg-black/20 px-2.5 py-1 text-[11px] opacity-85">
                          Replying to @{m.replyTo.sender_username || 'user'}: {(m.replyTo.body || '').slice(0, 60)}
                        </div>
                      )}

                      {(m.attachments || []).map((att) => (
                        <div key={att.id} className="mb-2">
                          {att.mime_type?.startsWith('image/') ? (
                            <img src={att.file_url} alt={att.file_name} className="rounded-xl max-h-56 object-cover" />
                          ) : att.mime_type?.startsWith('video/') ? (
                            <video src={att.file_url} controls className="rounded-xl max-h-56" />
                          ) : att.mime_type?.startsWith('audio/') ? (
                            <audio src={att.file_url} controls className="max-w-[240px]" />
                          ) : (
                            <a
                              href={att.file_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-2 underline text-xs"
                            >
                              <FileText className="w-4 h-4" />
                              {att.file_name}
                            </a>
                          )}
                        </div>
                      ))}

                      {m.body && <p className={`leading-relaxed ${m.isDeleted ? 'italic opacity-65' : ''}`}>{m.body}</p>}

                      <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] opacity-75 font-mono">
                        {m.isEdited && <span>edited</span>}
                        <span>{formatRelativeTime(m.createdAt)}</span>
                        {mine && <CheckCheck className="w-3 h-3" />}
                      </div>

                      {/* Quick Hover Actions */}
                      {!m.isDeleted && (
                        <div className="hidden group-hover:flex items-center gap-1 mt-1.5 pt-1 border-t border-white/15">
                          {QUICK_EMOJIS.slice(0, 3).map((em) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() =>
                                void apiFetch(`/api/messages/${m.id}/react`, {
                                  method: 'POST',
                                  body: JSON.stringify({ emoji: em }),
                                }).catch((err: any) => showToast(err?.message || 'Could not react', 'error'))
                              }
                              className="text-xs hover:scale-125 transition-transform"
                            >
                              {em}
                            </button>
                          ))}
                          <button type="button" onClick={() => setReplyTo(m)} title="Reply" className="ml-1">
                            <Reply className="w-3 h-3" />
                          </button>
                          <button type="button" onClick={() => setForwardMsg(m)} title="Forward">
                            <Forward className="w-3 h-3" />
                          </button>
                          {mine && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMsg(m);
                                  setBody(m.body);
                                }}
                                title="Edit"
                              >
                                <Edit3 className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void apiFetch(`/api/messages/${m.id}`, { method: 'DELETE' }).catch((err: any) =>
                                    showToast(err?.message || 'Could not delete message', 'error'),
                                  )
                                }
                                title="Delete"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {(m.reactions || []).length > 0 && (
                      <div className="flex gap-1 mt-0.5 px-1">
                        {(m.reactions || []).map((r, idx) => (
                          <span key={idx} className="text-xs bg-[#F0F2F8] dark:bg-[#181B22] rounded-full px-1.5 py-0.5 border border-black/10 dark:border-white/10">
                            {r.emoji}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {Object.values(typingUsers).length > 0 && (
                <p className="text-xs text-[#B9A5FF] italic">{Object.values(typingUsers).join(', ')} typing...</p>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Reply / Edit Banner */}
            {(replyTo || editingMsg) && (
              <div className="px-4 py-1.5 bg-[#8B5CF6]/15 flex items-center justify-between text-xs">
                <span>{editingMsg ? 'Editing message' : `Replying to @${replyTo?.sender?.username || 'user'}`}</span>
                <button
                  type="button"
                  onClick={() => {
                    setReplyTo(null);
                    setEditingMsg(null);
                    setBody('');
                  }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Stickers Drawer */}
            {showStickers && (
              <div className="px-4 py-2 border-t border-black/10 dark:border-white/10 flex gap-2 overflow-x-auto no-scrollbar">
                {STICKER_PACK.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={async () => {
                      try {
                        await apiFetch(`/api/conversations/${activeConv.id}/messages`, {
                          method: 'POST',
                          body: JSON.stringify({ body: st, messageType: 'sticker' }),
                        });
                        setShowStickers(false);
                      } catch (err: any) {
                        showToast(err?.message || 'Could not send sticker', 'error');
                      }
                    }}
                    className="px-3 py-1.5 rounded-xl bg-[#F0F2F8] dark:bg-[#181B22] text-xs font-medium shrink-0"
                  >
                    {st}
                  </button>
                ))}
              </div>
            )}

            {/* Composer */}
            <form onSubmit={handleSendText} className="p-3 border-t border-black/10 dark:border-white/[0.08] flex items-center gap-2">
              <label
                title="Attach image, video, or document"
                className="w-9 h-9 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center cursor-pointer text-[#9699A5]"
              >
                <Paperclip className="w-4 h-4" />
                <input type="file" className="hidden" onChange={(e) => void handleAttachFile(e.target.files?.[0] || null)} />
              </label>

              <button
                type="button"
                onClick={() => setShowStickers((s) => !s)}
                title="Stickers"
                className="w-9 h-9 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 flex items-center justify-center text-[#9699A5]"
              >
                <Smile className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => void handleToggleVoiceNote()}
                title={recordingVoice ? 'Stop voice note' : 'Record voice note'}
                className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                  recordingVoice ? 'bg-red-500 text-white' : 'hover:bg-black/5 dark:hover:bg-white/10 text-[#9699A5]'
                }`}
              >
                {recordingVoice ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>

              <input
                type="text"
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  wsSend({ type: e.target.value ? 'typing:start' : 'typing:stop', conversationId: activeConv.id });
                }}
                placeholder="Write a message..."
                className="flex-1 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2 text-sm focus:outline-none focus:border-[#8B5CF6]"
              />

              <button
                type="submit"
                className="w-10 h-10 rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white flex items-center justify-center"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </>
        )}
      </div>

      {/* New Chat / Create Group Modal */}
      {newChatOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-display font-bold">{groupMode ? 'Create Group Chat' : 'New Message'}</h3>
              <button type="button" onClick={() => setNewChatOpen(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] text-xs">
              <button
                type="button"
                onClick={() => setGroupMode(false)}
                className={`py-1.5 rounded-lg ${!groupMode ? 'bg-[#8B5CF6] text-white' : 'text-[#9699A5]'}`}
              >
                Direct Chat
              </button>
              <button
                type="button"
                onClick={() => setGroupMode(true)}
                className={`py-1.5 rounded-lg ${groupMode ? 'bg-[#8B5CF6] text-white' : 'text-[#9699A5]'}`}
              >
                Group Chat
              </button>
            </div>

            {groupMode && (
              <input
                type="text"
                value={groupTitle}
                onChange={(e) => setGroupTitle(e.target.value)}
                placeholder="Group name..."
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2 text-sm"
              />
            )}

            <div className="max-h-56 overflow-y-auto space-y-1.5">
              {allProfiles.map((p) => {
                const checked = selectedPeers.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      if (!groupMode) {
                        setSelectedPeers([p.id]);
                      } else {
                        setSelectedPeers((prev) => (prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id]));
                      }
                    }}
                    className={`w-full flex items-center justify-between p-2.5 rounded-xl border ${
                      checked ? 'border-[#8B5CF6] bg-[#8B5CF6]/15' : 'border-transparent hover:bg-black/5 dark:hover:bg-white/5'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Avatar src={p.avatarUrl} name={p.displayName || p.username} size="sm" />
                      <div className="text-left">
                        <p className="text-xs font-semibold">{p.displayName || p.username}</p>
                        <p className="text-[11px] text-[#9699A5]">@{p.username}</p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              disabled={selectedPeers.length === 0}
              onClick={() => void handleCreateConversation()}
              className="w-full rounded-xl bg-[#8B5CF6] py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {groupMode ? 'Create Group' : 'Open Chat'}
            </button>
          </div>
        </div>
      )}

      {/* Forward Message Modal */}
      {forwardMsg && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Forward Message</h3>
              <button type="button" onClick={() => setForwardMsg(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {conversations.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={async () => {
                    try {
                      await apiFetch(`/api/conversations/${c.id}/messages`, {
                        method: 'POST',
                        body: JSON.stringify({ body: `Forwarded: ${forwardMsg.body}`, messageType: 'forward' }),
                      });
                      setForwardMsg(null);
                      showToast(`Forwarded to ${c.title}`, 'success');
                    } catch (err: any) {
                      showToast(err?.message || 'Could not forward message', 'error');
                    }
                  }}
                  className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 text-left text-xs"
                >
                  <Avatar src={c.avatarUrl} name={c.title} size="xs" />
                  <span>{c.title}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
