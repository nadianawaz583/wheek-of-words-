import React, { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, Ban, CheckCircle, FileWarning, HardDrive, ShieldAlert, Trash2, Users } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import { useApp } from '../context/AppContext';
import { EmptyState, formatCompactCount } from './DesignSystem';

export const AdminDashboardView: React.FC = () => {
  const { user, setAuthModalOpen, refreshUser, showToast } = useApp();
  const [adminStatus, setAdminStatus] = useState<{ envPasscodeSet: boolean; claimed: boolean; isAdmin: boolean } | null>(null);
  const [passcode, setPasscode] = useState('');
  const [claiming, setClaiming] = useState(false);

  const [tab, setTab] = useState<'overview' | 'users' | 'reports' | 'logs'>('overview');
  const [metrics, setMetrics] = useState<any>(null);
  const [cloudinaryStatus, setCloudinaryStatus] = useState<{ configured: boolean; cloudName: string | null } | null>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [reports, setReports] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);

  const loadAdminStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{ envPasscodeSet: boolean; claimed: boolean; isAdmin: boolean }>('/api/auth/admin-status');
      setAdminStatus(res);
      return res;
    } catch {
      return null;
    }
  }, []);

  const loadAdminData = useCallback(async () => {
    try {
      const [ov, us, rep, lg, integ] = await Promise.all([
        apiFetch<any>('/api/admin/overview'),
        apiFetch<any>('/api/admin/users'),
        apiFetch<any>('/api/admin/reports'),
        apiFetch<any>('/api/admin/logs'),
        apiFetch<any>('/api/auth/integrations-status').catch(() => null),
      ]);
      setMetrics(ov?.metrics || null);
      if (integ) {
        setCloudinaryStatus({
          configured: Boolean(integ.cloudinaryConfigured),
          cloudName: integ.cloudinaryCloudName || null,
        });
      }
      setUsers(Array.isArray(us?.users) ? us.users : []);
      setReports(Array.isArray(rep?.reports) ? rep.reports : []);
      setLogs(Array.isArray(lg?.logs) ? lg.logs : []);
    } catch {
      // Not admin yet
    }
  }, []);

  useEffect(() => {
    loadAdminStatus()
      .then((st) => {
        if (st?.isAdmin) void loadAdminData();
      })
      .catch(() => {});
  }, [loadAdminStatus, loadAdminData, user?.id]);

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setClaiming(true);
    try {
      const res = await apiFetch<{ token: string }>('/api/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({ passcode }),
      });
      setAuthToken(res.token);
      await refreshUser();
      await loadAdminStatus();
      await loadAdminData();
      setPasscode('');
      showToast('Administrator privileges activated!', 'success');
    } catch (err: any) {
      showToast(err.message || 'Verification failed', 'error');
    } finally {
      setClaiming(false);
    }
  };

  if (!user) {
    return (
      <EmptyState
        icon={<ShieldAlert className="w-6 h-6" />}
        title="Sign in for Admin Console"
        description="Sign in to claim or verify administrator permissions for moderation and analytics."
        actionLabel="Sign In / Register"
        onAction={() => setAuthModalOpen(true)}
      />
    );
  }

  if (!adminStatus?.isAdmin) {
    return (
      <div className="max-w-md mx-auto rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <ShieldAlert className="w-6 h-6 text-[#8B5CF6]" />
          <div>
            <h2 className="text-lg font-display font-bold">Admin Console Access</h2>
            <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">
              {adminStatus?.envPasscodeSet
                ? 'Enter your configured ADMIN_PASSCODE secret to unlock.'
                : adminStatus?.claimed
                  ? 'Enter the administrator passcode claimed for this workspace.'
                  : 'First-run setup: choose an administrator passcode (min 6 chars) to claim ownership.'}
            </p>
          </div>
        </div>
        <form onSubmit={handleClaimAdmin} className="space-y-3">
          <input
            type="password"
            required
            minLength={6}
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            placeholder={adminStatus?.claimed || adminStatus?.envPasscodeSet ? 'Enter admin passcode' : 'Create initial admin passcode'}
            className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm"
          />
          <button type="submit" disabled={claiming} className="w-full rounded-xl bg-[#8B5CF6] py-2.5 text-sm font-semibold text-white">
            {claiming ? 'Verifying...' : adminStatus?.claimed ? 'Unlock Admin Console' : 'Claim Admin Access'}
          </button>
        </form>
      </div>
    );
  }

  const moderateUser = async (targetId: string, action: string, role?: string) => {
    try {
      await apiFetch(`/api/admin/users/${targetId}/moderate`, {
        method: 'POST',
        body: JSON.stringify({ action, role }),
      });
      await loadAdminData();
      showToast(`Applied ${action}`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Moderation action failed', 'error');
    }
  };

  const resolveReport = async (reportId: string, decision: 'resolved' | 'dismissed', removeTarget: boolean) => {
    try {
      await apiFetch(`/api/admin/reports/${reportId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ decision, removeTarget }),
      });
      await loadAdminData();
      showToast(`Report ${decision}`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Could not resolve report', 'error');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-bold">Admin & Moderation Console</h2>
          <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">Protected governance, reports queue, analytics, and audit logs</p>
        </div>
        <div className="inline-flex p-1 rounded-xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 text-xs">
          {(['overview', 'users', 'reports', 'logs'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 rounded-lg capitalize font-medium ${tab === t ? 'bg-[#8B5CF6] text-white' : 'text-[#9699A5]'}`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {tab === 'overview' && !metrics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-white dark:bg-[#111318] animate-pulse" />
          ))}
        </div>
      )}

      {tab === 'overview' && metrics && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'Total Users', value: metrics.totalUsers || 0 },
              { label: 'Published Posts', value: metrics.totalPosts || 0 },
              { label: 'Shorts & Views', value: `${metrics.totalReels || 0} / ${formatCompactCount(metrics.totalReelViews || 0)}` },
              { label: 'Open Reports', value: metrics.openReports || 0 },
              { label: 'Messages Sent', value: metrics.totalMessages || 0 },
              { label: 'Total Likes', value: metrics.totalLikes || 0 },
              { label: 'Live Streams', value: metrics.activeLives || 0 },
              { label: 'Media Storage', value: `${((metrics.storageBytes || 0) / (1024 * 1024)).toFixed(2)} MB` },
            ].map((m) => (
              <div key={m.label} className="rounded-2xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-4">
                <p className="text-xs text-[#5A5F72] dark:text-[#9699A5]">{m.label}</p>
                <p className="mt-1.5 text-xl font-display font-bold tabular-nums">{m.value}</p>
              </div>
            ))}
          </div>
          {cloudinaryStatus && (
            <div className="rounded-2xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <p className="font-semibold">Cloudinary Media Storage</p>
                <p className="text-[#5A5F72] dark:text-[#9699A5]">
                  {cloudinaryStatus.configured
                    ? `Connected to cloud "${cloudinaryStatus.cloudName}" for signed direct image, video, and audio uploads.`
                    : 'Pending credentials: set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in wrangler.jsonc or Secrets.'}
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full font-medium ${
                  cloudinaryStatus.configured
                    ? 'bg-emerald-500/15 text-emerald-500'
                    : 'bg-amber-500/15 text-amber-500'
                }`}
              >
                {cloudinaryStatus.configured ? 'Connected' : 'Pending Setup'}
              </span>
            </div>
          )}
        </div>
      )}

      {tab === 'users' && (
        <div className="rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-black/10 dark:border-white/10 text-[#9699A5]">
              <tr>
                <th className="p-3.5">User</th>
                <th className="p-3.5">Role</th>
                <th className="p-3.5 text-right">Posts</th>
                <th className="p-3.5 text-right">Followers</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5 dark:divide-white/5">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                  <td className="p-3.5">
                    <div className="font-semibold flex items-center gap-1">
                      {u.display_name}
                      {Boolean(u.is_verified) && <BadgeCheck className="w-3.5 h-3.5 text-[#8B5CF6]" />}
                    </div>
                    <div className="font-mono text-[#9699A5]">@{u.username}</div>
                  </td>
                  <td className="p-3.5">
                    <select
                      value={u.role}
                      onChange={(e) => void moderateUser(u.id, 'set_role', e.target.value)}
                      className="rounded-lg bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 px-2 py-1 text-xs"
                    >
                      {['user', 'creator', 'moderator', 'admin'].map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="p-3.5 text-right font-mono">{u.posts_count}</td>
                  <td className="p-3.5 text-right font-mono">{u.followers_count}</td>
                  <td className="p-3.5 text-right space-x-1.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => void moderateUser(u.id, u.is_verified ? 'unverify' : 'verify')}
                      className="px-2.5 py-1 rounded-lg bg-[#8B5CF6]/15 text-[#B9A5FF]"
                    >
                      {u.is_verified ? 'Unverify' : 'Verify'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void moderateUser(u.id, u.is_suspended ? 'unsuspend' : 'suspend')}
                      className={`px-2.5 py-1 rounded-lg ${u.is_suspended ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'}`}
                    >
                      {u.is_suspended ? 'Restore' : 'Suspend'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'reports' && (
        <div className="space-y-3">
          {reports.length === 0 ? (
            <EmptyState icon={<CheckCircle className="w-6 h-6" />} title="No open reports" description="Community reports submitted by users appear here." />
          ) : (
            reports.map((r) => (
              <div key={r.id} className="rounded-2xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-mono text-[#B9A5FF]">
                    {(r.target_type || 'item').toUpperCase()} · {r.status} · Reported by @{r.reporter_username || 'user'}
                  </p>
                  <p className="text-sm font-medium mt-1">{r.reason}</p>
                </div>
                {r.status === 'open' && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void resolveReport(r.id, 'resolved', true)}
                      className="px-3 py-1.5 rounded-xl bg-red-600 text-white text-xs font-medium inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Remove Content
                    </button>
                    <button
                      type="button"
                      onClick={() => void resolveReport(r.id, 'dismissed', false)}
                      className="px-3 py-1.5 rounded-xl bg-white/10 text-xs"
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'logs' && (
        <div className="rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] divide-y divide-black/5 dark:divide-white/5">
          {logs.length === 0 ? (
            <p className="p-6 text-xs text-[#9699A5] text-center">No moderation actions logged yet.</p>
          ) : (
            logs.map((l) => (
              <div key={l.id} className="p-3.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-semibold text-[#B9A5FF]">@{l.admin_username || 'admin'}</span> executed{' '}
                  <span className="font-mono">{l.action}</span> on <span className="font-mono">{l.target_type}:{l.target_id}</span>
                  {l.notes && <p className="text-[#9699A5] mt-0.5">{l.notes}</p>}
                </div>
                <span className="font-mono text-[#9699A5]">{l.created_at}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
