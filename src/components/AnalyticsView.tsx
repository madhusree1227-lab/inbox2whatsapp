import { useMemo } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Cell,
  PieChart,
  Pie,
} from 'recharts';
import { BarChart3 } from 'lucide-react';
import type { EmailRecord, NotificationRecord } from '../types/app';

interface AnalyticsViewProps {
  emails: EmailRecord[];
  notifications: NotificationRecord[];
}

const COLORS: Record<string, string> = {
  CRITICAL: '#DC2626',
  IMPORTANT: '#6D28D9',
  NORMAL: '#64748B',
  PROMOTIONS: '#0EA5E9',
  SPAM: '#D97706',
};

export function AnalyticsView({ emails, notifications }: AnalyticsViewProps) {
  const breakdown = useMemo(() => {
    const map: Record<string, number> = {
      CRITICAL: 0,
      IMPORTANT: 0,
      NORMAL: 0,
      PROMOTIONS: 0,
      SPAM: 0,
    };
    for (const e of emails) {
      map[e.classification] = (map[e.classification] || 0) + 1;
    }
    return Object.entries(map).map(([name, value]) => ({
      name,
      value,
      color: COLORS[name] || '#64748B',
    }));
  }, [emails]);

  const scoreBuckets = useMemo(() => {
    const buckets = [
      { range: '0–19', count: 0 },
      { range: '20–39', count: 0 },
      { range: '40–59', count: 0 },
      { range: '60–79', count: 0 },
      { range: '80–100', count: 0 },
    ];
    for (const e of emails) {
      const idx = Math.min(4, Math.floor(Math.max(0, e.importanceScore) / 20));
      buckets[idx].count += 1;
    }
    return buckets;
  }, [emails]);

  const topSenders = useMemo(() => {
    const counts = new Map<string, { sender: string; email: string; count: number; important: number }>();
    for (const e of emails) {
      const key = e.senderEmail.toLowerCase();
      const prev = counts.get(key) || { sender: e.sender, email: e.senderEmail, count: 0, important: 0 };
      prev.count += 1;
      if (e.classification === 'CRITICAL' || e.classification === 'IMPORTANT') {
        prev.important += 1;
      }
      counts.set(key, prev);
    }
    return Array.from(counts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);
  }, [emails]);

  const sentCount = notifications.filter((n) => n.status === 'sent').length;
  const deliveryRate =
    notifications.length > 0 ? Math.round((sentCount / notifications.length) * 100) : null;
  const spamRate =
    emails.length > 0
      ? Math.round((emails.filter((e) => e.isSpam || e.classification === 'SPAM').length / emails.length) * 100)
      : 0;
  const avgScore =
    emails.length > 0
      ? Math.round(emails.reduce((sum, e) => sum + e.importanceScore, 0) / emails.length)
      : 0;

  if (emails.length === 0) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Analytics</h1>
          <p className="text-sm text-[#64748B] mt-0.5">
            Real metrics derived exclusively from your synchronized Gmail inbox.
          </p>
        </div>
        <div className="bg-white border border-[#E4E1EE] rounded-xl py-16 px-6 text-center">
          <BarChart3 className="w-10 h-10 text-[#94A3B8] mx-auto mb-3" />
          <p className="text-base font-semibold text-[#0F172A] mb-1">No data to visualize yet</p>
          <p className="text-sm text-[#64748B] max-w-md mx-auto">
            Sync your Gmail inbox from the Dashboard or Inbox view to populate classification charts, importance distributions, and top sender insights.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Analytics</h1>
        <p className="text-sm text-[#64748B] mt-0.5">
          Classification accuracy, spam ratio, and WhatsApp alert delivery statistics.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
          <p className="text-xs text-[#64748B] mb-1">Emails Analyzed</p>
          <p className="text-2xl font-bold tabular-nums text-[#0F172A]">{emails.length}</p>
        </div>
        <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
          <p className="text-xs text-[#64748B] mb-1">Average Importance</p>
          <p className="text-2xl font-bold tabular-nums text-[#6D28D9]">{avgScore}/100</p>
        </div>
        <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
          <p className="text-xs text-[#64748B] mb-1">Spam Rate</p>
          <p className="text-2xl font-bold tabular-nums text-[#B45309]">{spamRate}%</p>
        </div>
        <div className="bg-white border border-[#E4E1EE] rounded-xl p-4">
          <p className="text-xs text-[#64748B] mb-1">Alert Confirmation Rate</p>
          <p className="text-2xl font-bold tabular-nums text-[#15803D]">
            {deliveryRate !== null ? `${deliveryRate}%` : '—'}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-[#E4E1EE] rounded-xl p-5">
          <h2 className="text-base font-semibold text-[#0F172A] mb-1">Category Distribution</h2>
          <p className="text-xs text-[#64748B] mb-4">Share of emails per AI category</p>
          <div className="h-[240px] w-full flex flex-col sm:flex-row items-center gap-4">
            <div className="h-full w-full sm:w-1/2">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={breakdown.filter((b) => b.value > 0)}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={52}
                    outerRadius={84}
                    paddingAngle={2}
                  >
                    {breakdown
                      .filter((b) => b.value > 0)
                      .map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="w-full sm:w-1/2 space-y-2 text-xs">
              {breakdown.map((b) => (
                <div key={b.name} className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-[#334155]">
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ backgroundColor: b.color }}
                    />
                    {b.name}
                  </span>
                  <span className="font-semibold text-[#0F172A] tabular-nums">{b.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-[#E4E1EE] rounded-xl p-5">
          <h2 className="text-base font-semibold text-[#0F172A] mb-1">Importance Score Distribution</h2>
          <p className="text-xs text-[#64748B] mb-4">Volume across 20-point priority buckets</p>
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={scoreBuckets} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <XAxis dataKey="range" tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: '#F3F0FA' }} />
                <Bar dataKey="count" fill="#6D28D9" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="bg-white border border-[#E4E1EE] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E4E1EE]">
          <h2 className="text-base font-semibold text-[#0F172A]">Top Senders</h2>
          <p className="text-xs text-[#64748B]">Most frequent senders in your synced messages</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8F7FC] border-b border-[#E4E1EE] text-xs text-[#64748B]">
                <th className="py-2.5 px-5">Sender</th>
                <th className="py-2.5 px-5 text-right">Total Emails</th>
                <th className="py-2.5 px-5 text-right">Important / Critical</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E4E1EE] text-sm">
              {topSenders.map((s) => (
                <tr key={s.email} className="hover:bg-[#F8F7FC]">
                  <td className="py-3 px-5">
                    <p className="font-medium text-[#0F172A]">{s.sender}</p>
                    <p className="text-xs text-[#64748B]">{s.email}</p>
                  </td>
                  <td className="py-3 px-5 text-right tabular-nums text-[#0F172A]">{s.count}</td>
                  <td className="py-3 px-5 text-right tabular-nums font-medium text-[#6D28D9]">
                    {s.important}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
