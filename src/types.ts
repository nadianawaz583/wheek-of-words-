export interface UserSettings {
  theme: 'dark' | 'light';
  showOnlineStatus: boolean;
  showLastSeen: boolean;
  allowMessageRequests: boolean;
  pushNotifications: boolean;
  storyPrivacy: 'everyone' | 'followers' | 'close_friends';
}

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  website: string;
  avatarUrl: string;
  coverUrl: string;
  email?: string | null;
  isPrivate: boolean;
  isVerified: boolean;
  role: string;
  isAdmin?: boolean;
  emailVerified?: boolean;
  twoFactorEnabled?: boolean;
  followersCount: number;
  followingCount: number;
  likesTotal?: number;
  followStatus?: 'pending' | 'accepted' | null;
  canViewContent?: boolean;
  settings?: UserSettings;
}

export interface AuthorMini {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  isVerified: boolean;
}

export interface PostMediaItem {
  id: string;
  media_url: string;
  media_type: 'image' | 'video';
  filter_name: string;
  aspect_ratio?: string;
}

export interface PostItem {
  id: string;
  caption: string;
  location: string;
  category: string;
  createdAt: string;
  updatedAt: string;
  author: AuthorMini;
  media: PostMediaItem[];
  likesCount: number;
  commentsCount: number;
  repostsCount: number;
  isLiked: boolean;
  isSaved: boolean;
  repostOf?: {
    id: string;
    caption: string;
    author: AuthorMini;
    media: PostMediaItem[];
  } | null;
}

export interface CommentItem {
  id: string;
  postId: string;
  parentId: string | null;
  body: string;
  createdAt: string;
  author: AuthorMini;
}

export interface StoryOverlay {
  id: string;
  type: 'text' | 'sticker' | 'gif';
  content: string;
  x: number;
  y: number;
  color?: string;
}

export interface StoryItem {
  id: string;
  mediaUrl: string;
  mediaType: 'image' | 'video';
  caption: string;
  musicTitle: string;
  overlays: StoryOverlay[];
  pollQuestion: string;
  pollOptions: string[];
  pollCounts: number[];
  myVote: number | null;
  questionPrompt: string;
  questionAnswers: { id: string; answer_text: string; username: string; display_name: string }[];
  privacy: 'everyone' | 'close_friends';
  expiresAt: string;
  createdAt: string;
  viewed: boolean;
  viewersCount: number;
  viewers: { id: string; username: string; display_name: string; avatar_url: string; viewed_at: string }[];
  author: AuthorMini;
}

export interface ReelItem {
  id: string;
  videoUrl: string;
  posterUrl: string;
  caption: string;
  soundName: string;
  trimStart: number;
  trimEnd: number;
  durationSeconds: number;
  viewsCount: number;
  repostsCount: number;
  likesCount: number;
  commentsCount: number;
  isLiked: boolean;
  isSaved: boolean;
  createdAt: string;
  author: AuthorMini;
}

export interface ConversationMember {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  isVerified: boolean;
  role: 'admin' | 'member';
  isOnline: boolean;
  lastSeenAt: string | null;
  lastReadAt: string;
}

export interface ConversationItem {
  id: string;
  isGroup: boolean;
  title: string;
  avatarUrl: string;
  disappearingSeconds: number;
  isPinned: boolean;
  isArchived: boolean;
  isMuted: boolean;
  isRequest: boolean;
  myRole: 'admin' | 'member';
  unreadCount: number;
  members: ConversationMember[];
  peer: ConversationMember | null;
  lastMessage: {
    id: string;
    body: string;
    messageType: string;
    senderUsername: string;
    createdAt: string;
  } | null;
  updatedAt: string;
}

export interface ChatMessageItem {
  id: string;
  conversationId: string;
  senderId: string;
  sender: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string;
  };
  replyTo?: { id: string; body: string; message_type: string; sender_username: string } | null;
  messageType: 'text' | 'image' | 'video' | 'voice' | 'document' | 'gif' | 'sticker' | 'forward' | 'call_log';
  body: string;
  isEdited: boolean;
  isDeleted: boolean;
  deliveredAt: string;
  expiresAt: string | null;
  createdAt: string;
  attachments: { id: string; file_url: string; file_name: string; mime_type: string; size_bytes: number; duration_ms: number }[];
  reactions: { emoji: string; user_id: string; username: string }[];
}

export interface NotificationItem {
  id: string;
  type: string;
  entityId: string | null;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
  actor: { id: string; username: string; displayName: string; avatarUrl: string } | null;
}

export interface LiveStreamItem {
  id: string;
  host_id: string;
  host_username: string;
  host_display_name: string;
  host_avatar_url: string;
  host_verified: number;
  title: string;
  category: string;
  thumbnail_url: string;
  status: 'live' | 'ended';
  peak_viewers: number;
  viewers_count: number;
  started_at: string;
}

export type AppSection =
  | 'feed'
  | 'explore'
  | 'shorts'
  | 'camera'
  | 'messages'
  | 'live'
  | 'notifications'
  | 'profile'
  | 'admin';
