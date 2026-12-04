import React, { useCallback, useEffect, useState } from 'react';
import { Eye, Hash, Music, Radio, Search, TrendingUp, Users } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useApp } from '../context/AppContext';
import type { LiveStreamItem, PostItem } from '../types';
import { Avatar, EmptyState, VerifiedBadge, formatCompactCount } from './DesignSystem';
import { PostCard } from './FeedView';

const CATEGORIES = ['All', 'Photography', 'Cinema', 'Art', 'Music', 'Travel', 'Tech'];

export const ExploreView: React.FC = () => {
  const { openProfile, setSection, showToast } = useApp();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [users, setUsers] = useState<any[]>([]);
  const [hashtags, setHashtags] = useState<{ tag: string; usage_count: number }[]>([]);
  const [posts, setPosts] = useState<PostItem[]>([]);
  const [sounds, setSounds] = useState<{ name: string; uses: number; plays: number }[]>([]);
  const [lives, setLives] = useState<LiveStreamItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const loadExplore = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (category !== 'All') params.set('category', category);
      const [exp, liveRes] = await Promise.all([
        apiFetch<any>(`/api/explore?${params.toString()}`),
        apiFetch<{ streams: LiveStreamItem[] }>('/api/live'),
      ]);
      setUsers(Array.isArray(exp?.users) ? exp.users : []);
      setHashtags(Array.isArray(exp?.hashtags) ? exp.hashtags : []);
      setPosts(Array.isArray(exp?.posts) ? exp.posts : []);
      setSounds(Array.isArray(exp?.trendingSounds) ? exp.trendingSounds : []);
      setLives(Array.isArray(liveRes?.streams) ? liveRes.streams : []);
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load discovery results.');
    } finally {
      setLoading(false);
    }
  }, [query, category]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadExplore(), 220);
    return () => window.clearTimeout(t);
  }, [loadExplore]);

  return (
    <div className="space-y-6">
      {/* Search Bar */}
      <div className="relative">
        <Search className="w-4 h-4 text-[#9699A5] absolute left-4 top-3.5" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search creators, #hashtags, places, or posts..."
          className="w-full rounded-2xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] pl-11 pr-4 py-3 text-sm focus:outline-none focus:border-[#8B5CF6]"
        />
      </div>

      {/* Category Filter Buttons */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        {CATEGORIES.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setCategory(c)}
            className={`px-4 py-2 rounded-xl text-xs font-medium whitespace-nowrap transition-colors ${
              category === c
                ? 'bg-[#8B5CF6] text-white'
                : 'bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 text-[#5A5F72] dark:text-[#9699A5] hover:text-white'
            }`}
          >
            {c}
          </button>
        ))}
      </div>

      {/* Live Streams Strip (Matching Search Mockup) */}
      {lives.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-display font-bold flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#8B5CF6]" /> Live & Premieres
            </h3>
            <button type="button" onClick={() => setSection('live')} className="text-xs text-[#8B5CF6] dark:text-[#B9A5FF] hover:underline">
              Open Live Hub
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {lives.slice(0, 2).map((stream) => (
              <button
                key={stream.id}
                type="button"
                onClick={() => setSection('live')}
                className="relative aspect-[16/10] rounded-2xl overflow-hidden bg-[#111318] text-left group border border-white/10"
              >
                {stream.thumbnail_url && (
                  <img
                    src={stream.thumbnail_url}
                    alt={stream.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                  />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-black/40 p-3.5 flex flex-col justify-between">
                  <div className="flex items-center justify-between text-xs text-white">
                    <span className={`px-2 py-0.5 rounded-lg font-semibold ${stream.status === 'live' ? 'bg-[#8B5CF6]' : 'bg-black/60'}`}>
                      {stream.status === 'live' ? 'Live' : 'Replay'}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono bg-black/50 px-2 py-0.5 rounded-lg">
                      <Eye className="w-3 h-3" /> {formatCompactCount(stream.viewers_count || stream.peak_viewers || 0)}
                    </span>
                  </div>
                  <div className="text-white">
                    <p className="text-sm font-semibold truncate">{stream.title}</p>
                    <p className="text-xs text-white/75">@{stream.host_username}</p>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Popular Creators */}
      <section className="space-y-3">
        <h3 className="text-sm font-display font-bold flex items-center gap-2">
          <Users className="w-4 h-4 text-[#8B5CF6]" /> Creators
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {users.slice(0, 6).map((u) => (
            <button
              key={u.id}
              type="button"
              onClick={() => openProfile(u.username)}
              className="flex items-center gap-3 p-3.5 rounded-2xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] hover:border-[#8B5CF6]/50 text-left transition-colors"
            >
              <Avatar src={u.avatarUrl} name={u.displayName || u.username || 'Creator'} size="md" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1 text-sm font-semibold truncate">
                  {u.displayName || u.username || 'Creator'}
                  {u.isVerified && <VerifiedBadge />}
                </div>
                <p className="text-xs text-[#5A5F72] dark:text-[#9699A5] truncate">
                  @{u.username} · {formatCompactCount(u.followersCount || 0)} followers
                </p>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Trending Hashtags & Popular Sounds */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="rounded-2xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-4 space-y-2.5">
          <h3 className="text-sm font-display font-bold flex items-center gap-2">
            <Hash className="w-4 h-4 text-[#8B5CF6]" /> Trending Tags
          </h3>
          <div className="divide-y divide-black/5 dark:divide-white/5">
            {hashtags.slice(0, 5).map((h) => (
              <button
                key={h.tag}
                type="button"
                onClick={() => setQuery(`#${h.tag}`)}
                className="w-full py-2 flex items-center justify-between text-xs hover:text-[#B9A5FF]"
              >
                <span className="font-medium">#{h.tag}</span>
                <span className="font-mono text-[#9699A5]">{h.usage_count} posts</span>
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-4 space-y-2.5">
          <h3 className="text-sm font-display font-bold flex items-center gap-2">
            <Music className="w-4 h-4 text-[#8B5CF6]" /> Popular Sounds
          </h3>
          <div className="divide-y divide-black/5 dark:divide-white/5">
            {sounds.slice(0, 5).map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => {
                  setSection('shorts');
                  showToast(`Listening to ${s.name}`, 'info');
                }}
                className="w-full py-2 flex items-center justify-between text-xs hover:text-[#B9A5FF] text-left gap-2"
              >
                <span className="font-medium truncate">{s.name}</span>
                <span className="font-mono text-[#9699A5] shrink-0">{formatCompactCount(s.plays)}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Trending Posts */}
      <section className="space-y-4">
        <h3 className="text-sm font-display font-bold flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-[#8B5CF6]" /> Trending Posts
        </h3>
        {loading ? (
          <div className="h-64 rounded-3xl bg-white dark:bg-[#111318] animate-pulse" />
        ) : loadError && posts.length === 0 ? (
          <EmptyState
            icon={<Search className="w-6 h-6" />}
            title="Could not load discovery"
            description={loadError}
            actionLabel="Retry"
            onAction={() => void loadExplore()}
          />
        ) : posts.length === 0 ? (
          <EmptyState
            icon={<Search className="w-6 h-6" />}
            title="No matching posts"
            description="Try clearing your search query or selecting All categories."
          />
        ) : (
          <div className="space-y-5">
            {posts.map((p) => (
              <PostCard key={p.id} post={p} onUpdated={() => void loadExplore()} onHashtagClick={(tag) => setQuery(`#${tag}`)} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
