import React, { useEffect, useState } from 'react';
import { Check, KeyRound, Lock, Mail, ShieldCheck, User as UserIcon, X } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import { useApp } from '../context/AppContext';
import { BrandMark } from './DesignSystem';

type AuthMode = 'login' | 'register' | 'verify' | 'reset';

export const AuthModal: React.FC = () => {
  const { authModalOpen, setAuthModalOpen, refreshUser, showToast } = useApp();
  const [mode, setMode] = useState<AuthMode>('register');

  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [needs2FA, setNeeds2FA] = useState(false);

  const [usernameStatus, setUsernameStatus] = useState<{ available: boolean; reason: string } | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [previewVerifyCode, setPreviewVerifyCode] = useState<string | null>(null);
  const [verifyEmailSent, setVerifyEmailSent] = useState(false);

  const [resetToken, setResetToken] = useState('');
  const [resetPreview, setResetPreview] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const [googleConfigured, setGoogleConfigured] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authModalOpen) return;
    apiFetch<{ googleOAuthConfigured: boolean }>('/api/auth/integrations-status')
      .then((d) => setGoogleConfigured(d.googleOAuthConfigured))
      .catch(() => {});
  }, [authModalOpen]);

  useEffect(() => {
    if (mode !== 'register' || username.trim().length < 3) {
      setUsernameStatus(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch<{ available: boolean; reason: string }>(
          `/api/auth/check-username?username=${encodeURIComponent(username.trim())}`,
        );
        setUsernameStatus(res);
      } catch {
        setUsernameStatus(null);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [username, mode]);

  if (!authModalOpen) return null;

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; emailSent?: boolean; verificationPreviewCode?: string }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, username, displayName, password }),
      });
      setAuthToken(res.token);
      await refreshUser();
      if (res.emailSent || res.verificationPreviewCode) {
        setVerifyEmailSent(Boolean(res.emailSent));
        setPreviewVerifyCode(res.verificationPreviewCode || null);
        setVerifyCode('');
        setMode('verify');
        showToast(
          res.emailSent ? 'Account created! Check your email for the verification code.' : 'Account created! Verify your email code below.',
          'success',
        );
      } else {
        setAuthModalOpen(false);
        showToast('Welcome to Wheel of Words!', 'success');
      }
    } catch (err: any) {
      setError(err.message || 'Registration failed');
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch<{ token?: string; requiresTwoFactor?: boolean; message?: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password, twoFactorCode: needs2FA ? twoFactorCode : undefined }),
      });
      if (res.requiresTwoFactor) {
        setNeeds2FA(true);
        setBusy(false);
        return;
      }
      if (res.token) {
        setAuthToken(res.token);
        await refreshUser();
        setAuthModalOpen(false);
        setNeeds2FA(false);
        showToast('Signed in to Wheel of Words', 'success');
      }
    } catch (err: any) {
      setError(err.message || 'Sign in failed');
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch<{ emailSent?: boolean; verificationPreviewCode?: string; alreadyVerified?: boolean }>(
        '/api/auth/resend-verification',
        { method: 'POST' },
      );
      if (res.alreadyVerified) {
        await refreshUser();
        setAuthModalOpen(false);
        showToast('Email is already verified!', 'success');
        return;
      }
      setVerifyEmailSent(Boolean(res.emailSent));
      setPreviewVerifyCode(res.verificationPreviewCode || null);
      showToast(res.emailSent ? 'Verification email sent!' : 'Generated a fresh verification code.', 'info');
    } catch (err: any) {
      setError(err.message || 'Could not resend verification code');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiFetch('/api/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ code: verifyCode }),
      });
      await refreshUser();
      setAuthModalOpen(false);
      showToast('Email verified!', 'success');
    } catch (err: any) {
      setError(err.message || 'Invalid verification code');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestReset = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch<{ resetTokenPreview?: string; message: string }>('/api/auth/request-reset', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      if (res.resetTokenPreview) setResetPreview(res.resetTokenPreview);
      showToast(res.message, 'info');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiFetch('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email, token: resetToken, newPassword }),
      });
      setMode('login');
      setIdentifier(email);
      showToast('Password updated! You can now sign in.', 'success');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="relative w-full max-w-md rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 p-6 sm:p-7 shadow-2xl">
        <button
          type="button"
          onClick={() => setAuthModalOpen(false)}
          aria-label="Close"
          className="absolute top-5 right-5 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl text-[#9699A5] hover:text-white hover:bg-white/10 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <BrandMark size={38} />
          <div>
            <h2 className="text-lg font-display font-bold">Wheel of Words</h2>
            <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">Connect. Create. Share. Express.</p>
          </div>
        </div>

        {mode !== 'verify' && (
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] mb-5">
            {(['register', 'login', 'reset'] as AuthMode[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setMode(tab);
                  setError('');
                }}
                className={`py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                  mode === tab
                    ? 'bg-[#8B5CF6] text-white'
                    : 'text-[#5A5F72] dark:text-[#9699A5] hover:text-[#090B10] dark:hover:text-white'
                }`}
              >
                {tab === 'register' ? 'Create Account' : tab === 'login' ? 'Sign In' : 'Reset'}
              </button>
            ))}
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-400">
            {error}
          </div>
        )}

        {mode === 'register' && (
          <form onSubmit={handleRegister} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">Display Name</label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Eleanor Rosie"
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#8B5CF6]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">Username</label>
              <div className="relative">
                <UserIcon className="w-4 h-4 text-[#9699A5] absolute left-3.5 top-3" />
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                  placeholder="eleanor_rosie"
                  className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 pl-10 pr-3.5 py-2.5 text-sm font-mono focus:outline-none focus:border-[#8B5CF6]"
                />
              </div>
              {usernameStatus && (
                <p className={`mt-1 text-xs flex items-center gap-1 ${usernameStatus.available ? 'text-emerald-400' : 'text-red-400'}`}>
                  {usernameStatus.available && <Check className="w-3.5 h-3.5" />}
                  {usernameStatus.reason}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">Email</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#9699A5] absolute left-3.5 top-3" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@domain.com"
                  className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 pl-10 pr-3.5 py-2.5 text-sm focus:outline-none focus:border-[#8B5CF6]"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#9699A5] absolute left-3.5 top-3" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 pl-10 pr-3.5 py-2.5 text-sm focus:outline-none focus:border-[#8B5CF6]"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy || (usernameStatus !== null && !usernameStatus.available)}
              className="w-full rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] disabled:opacity-50 py-3 text-sm font-semibold text-white transition-colors"
            >
              {busy ? 'Creating account...' : 'Create Account'}
            </button>
          </form>
        )}

        {mode === 'login' && (
          <form onSubmit={handleLogin} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">Email or Username</label>
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="username or email"
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#8B5CF6]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#8B5CF6]"
              />
            </div>
            {needs2FA && (
              <div>
                <label className="block text-xs font-medium text-[#B9A5FF] mb-1">2FA Verification Code</label>
                <input
                  type="text"
                  required
                  value={twoFactorCode}
                  onChange={(e) => setTwoFactorCode(e.target.value)}
                  placeholder="6-digit code"
                  className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-[#8B5CF6] px-3.5 py-2.5 text-sm font-mono"
                />
              </div>
            )}
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] disabled:opacity-50 py-3 text-sm font-semibold text-white transition-colors"
            >
              {busy ? 'Signing in...' : 'Sign In'}
            </button>
          </form>
        )}

        {mode === 'verify' && (
          <form onSubmit={handleVerifyEmail} className="space-y-4">
            <div className="flex items-center gap-2 text-[#6D28D9] dark:text-[#B9A5FF] text-sm font-medium">
              <ShieldCheck className="w-5 h-5" />
              Verify your email address
            </div>
            {verifyEmailSent ? (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-700 dark:text-emerald-300">
                We sent a 6-digit verification code to <span className="font-semibold">{email}</span>. Enter it below.
              </div>
            ) : previewVerifyCode ? (
              <div className="rounded-xl bg-[#8B5CF6]/10 border border-[#8B5CF6]/30 p-3 text-xs space-y-2">
                <p className="text-[#5A5F72] dark:text-[#9699A5]">
                  Email delivery is awaiting provider config (`RESEND_API_KEY`). Use your generated verification code:
                </p>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-lg font-bold tracking-widest text-[#6D28D9] dark:text-[#B9A5FF]">
                    {previewVerifyCode}
                  </span>
                  <button
                    type="button"
                    onClick={() => setVerifyCode(previewVerifyCode)}
                    className="px-2.5 py-1 rounded-lg bg-[#8B5CF6] text-white text-xs font-medium hover:bg-[#7C3AED]"
                  >
                    Use Code
                  </button>
                </div>
              </div>
            ) : null}
            <input
              type="text"
              required
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value)}
              placeholder="Enter 6-digit verification code"
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm font-mono"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy}
                className="flex-1 rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] disabled:opacity-50 py-2.5 text-sm font-semibold text-white"
              >
                Verify Email
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResendVerification()}
                className="px-3.5 rounded-xl border border-black/10 dark:border-white/10 text-xs font-medium hover:border-[#8B5CF6]"
              >
                Resend
              </button>
              <button
                type="button"
                onClick={() => setAuthModalOpen(false)}
                className="px-4 rounded-xl border border-black/10 dark:border-white/10 text-sm"
              >
                Later
              </button>
            </div>
          </form>
        )}

        {mode === 'reset' && (
          <form onSubmit={handleCompleteReset} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">Account Email</label>
              <div className="flex gap-2">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@domain.com"
                  className="flex-1 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm"
                />
                <button
                  type="button"
                  onClick={() => void handleRequestReset()}
                  disabled={busy || !email}
                  className="px-3.5 rounded-xl bg-[#181B22] text-white text-xs font-medium border border-white/10 hover:border-[#8B5CF6]"
                >
                  Send Code
                </button>
              </div>
            </div>
            {resetPreview && (
              <div className="rounded-xl bg-[#8B5CF6]/10 border border-[#8B5CF6]/30 p-3 text-xs flex items-center justify-between gap-2">
                <div>
                  <span className="text-[#5A5F72] dark:text-[#9699A5]">Reset Code: </span>
                  <span className="font-mono font-bold text-[#6D28D9] dark:text-[#B9A5FF]">{resetPreview}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setResetToken(resetPreview)}
                  className="px-2.5 py-1 rounded-lg bg-[#8B5CF6] text-white text-xs font-medium hover:bg-[#7C3AED]"
                >
                  Use Code
                </button>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">Reset Token</label>
              <input
                type="text"
                required
                value={resetToken}
                onChange={(e) => setResetToken(e.target.value)}
                placeholder="8-character code"
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5A5F72] dark:text-[#9699A5] mb-1">New Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm"
              />
            </div>
            <button type="submit" disabled={busy} className="w-full rounded-xl bg-[#8B5CF6] py-2.5 text-sm font-semibold text-white">
              Update Password
            </button>
          </form>
        )}

        <div className="mt-5 pt-4 border-t border-black/10 dark:border-white/10 flex items-center justify-between text-xs text-[#5A5F72] dark:text-[#9699A5]">
          <span className="flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-[#8B5CF6]" />
            Google Sign-In
          </span>
          <span>{googleConfigured ? 'Ready' : 'Awaiting VITE_GOOGLE_CLIENT_ID config'}</span>
        </div>
      </div>
    </div>
  );
};
