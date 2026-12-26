import { useMemo, useState } from 'react';
import {
  Search,
  RefreshCw,
  ShieldAlert,
  Paperclip,
  Send,
  X,
  ArrowUpDown,
  AlertTriangle,
  CheckCircle2,
  Mail,
} from 'lucide-react';
import type { EmailClassification, EmailRecord } from '../types/app';

interface EmailsViewProps {
  mode: 'inbox' | 'important' | 'spam';
  emails: EmailRecord[];
  selectedEmail: EmailRecord | null;
  gmailTokenActive: boolean;
  gmailAddress?: string;
  syncing: boolean;
  reanalyzingId: string | null;
  sendingAlertId: string | null;
  onSelectEmail: (email: EmailRecord | null) => void;
  onSyncNow: () => void;
  onConnectGmail: () => void;
  onOverrideClassification: (email: EmailRecord, next: EmailClassification) => void;
  onReanalyze: (email: EmailRecord) => void;
  onManualWhatsAppAlert: (email: EmailRecord) => void;
}

const PAGE_SIZE = 12;

function classTextColor(c: EmailClassification): string {
  switch (c) {
    case 'CRITICAL':
      return 'text-[#DC2626]';
    case 'IMPORTANT':
      return 'text-[#6D28D9]';
    case 'SPAM':
      return 'text-[#B45309]';
    case 'PROMOTIONS':
      return 'text-[#0369A1]';
    default:
      return 'text-[#475569]';
  }
}

export function EmailsView({
  mode,
  emails,
  selectedEmail,
  gmailTokenActive,
  gmailAddress,
  syncing,
  reanalyzingId,
  sendingAlertId,
  onSelectEmail,
  onSyncNow,
  onConnectGmail,
  onOverrideClassification,
  onReanalyze,
  onManualWhatsAppAlert,
}: EmailsViewProps) {
  const [search, setSearch] = useState('');
  const [filterClass, setFilterClass] = useState<string>('ALL');
  const [dateFilter, setDateFilter] = useState<'all' | '24h' | '7d' | '30d'>('all');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const [page, setPage] = useState(1);

  const viewTitle =
    mode === 'important' ? 'Important Emails' : mode === 'spam' ? 'Spam Detection' : 'Inbox';
  const viewSubtitle =
    mode === 'important'
      ? 'Critical and important emails prioritized by Gemini AI.'
      : mode === 'spam'
      ? 'Suspicious messages, phishing indicators, and flagged attachments. Links and files are never opened automatically.'
      : 'All messages fetched from your real Gmail inbox.';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = Date.now();
    return emails
      .filter((email) => {
        if (mode === 'important') {
          if (email.classification !== 'CRITICAL' && email.classification !== 'IMPORTANT') return false;
        }
        if (mode === 'spam') {
          if (!email.isSpam && email.classification !== 'SPAM') return false;
        }
        if (filterClass !== 'ALL' && email.classification !== filterClass) return false;
        if (dateFilter !== 'all') {
          const ts = new Date(email.receivedAt).getTime();
          const windowMs =
            dateFilter === '24h'
              ? 86400 * 1000
              : dateFilter === '7d'
              ? 7 * 86400 * 1000
              : 30 * 86400 * 1000;
          if (!Number.isFinite(ts) || now - ts > windowMs) return false;
        }
        if (q) {
          const hay = `${email.sender} ${email.senderEmail} ${email.subject} ${email.aiSummary}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const ta = new Date(a.receivedAt).getTime();
        const tb = new Date(b.receivedAt).getTime();
        return sortOrder === 'newest' ? tb - ta : ta - tb;
      });
  }, [emails, mode, search, filterClass, dateFilter, sortOrder]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">{viewTitle}</h1>
          <p className="text-sm text-[#64748B] mt-0.5">{viewSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={onSyncNow}
          disabled={syncing}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? 'Syncing...' : 'Sync Gmail'}
        </button>
      </div>

      {!gmailTokenActive && (
        <div className="bg-[#F5F3FF] border border-[#DDD6FE] rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="text-xs text-[#4C1D95] leading-relaxed">
            {gmailAddress
              ? `Authorize read-only Gmail access for ${gmailAddress} (or switch accounts) to fetch new messages in this browser session.`
              : 'Connect your personal Gmail account with read-only OAuth to start syncing your inbox.'}
          </p>
          <button
            type="button"
            onClick={onConnectGmail}
            className="px-3.5 py-1.5 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap shrink-0"
          >
            {gmailAddress ? 'Reconnect Gmail' : 'Connect Gmail'}
          </button>
        </div>
      )}

      {/* Filters toolbar */}
      <div className="bg-white border border-[#E4E1EE] rounded-xl p-3.5 flex flex-col lg:flex-row gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
          <label htmlFor="email-search" className="sr-only">
            Search emails by sender or subject
          </label>
          <input
            id="email-search"
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by sender, email, or subject..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-[#E4E1EE] text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#6D28D9] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === 'inbox' && (
            <select
              aria-label="Filter by classification"
              value={filterClass}
              onChange={(e) => {
                setFilterClass(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm text-[#0F172A] bg-white"
            >
              <option value="ALL">All Categories</option>
              <option value="CRITICAL">Critical</option>
              <option value="IMPORTANT">Important</option>
              <option value="NORMAL">Normal</option>
              <option value="PROMOTIONS">Promotions</option>
              <option value="SPAM">Spam</option>
            </select>
          )}

          <select
            aria-label="Filter by date range"
            value={dateFilter}
            onChange={(e) => {
              setDateFilter(e.target.value as 'all' | '24h' | '7d' | '30d');
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm text-[#0F172A] bg-white"
          >
            <option value="all">Any Time</option>
            <option value="24h">Last 24 Hours</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>

          <button
            type="button"
            onClick={() => setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            {sortOrder === 'newest' ? 'Newest' : 'Oldest'}
          </button>
        </div>
      </div>

      {/* Main List + Detail Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div
          className={`bg-white border border-[#E4E1EE] rounded-xl overflow-hidden ${
            selectedEmail ? 'lg:col-span-6' : 'lg:col-span-12'
          }`}
        >
          {pageItems.length === 0 ? (
            <div className="py-14 px-6 text-center">
              <Mail className="w-9 h-9 text-[#94A3B8] mx-auto mb-3" />
              <p className="text-sm font-semibold text-[#0F172A] mb-1">
                {emails.length === 0 ? 'No Gmail messages synced yet' : 'No matching emails'}
              </p>
              <p className="text-xs text-[#64748B] max-w-sm mx-auto">
                {emails.length === 0
                  ? 'Click Sync Gmail above to fetch your real inbox messages and classify them with Gemini AI.'
                  : 'Try adjusting your search query or filters.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#E4E1EE]">
              {pageItems.map((email) => {
                const active = selectedEmail?.emailId === email.emailId;
                return (
                  <button
                    key={email.emailId}
                    type="button"
                    onClick={() => onSelectEmail(email)}
                    className={`w-full text-left px-4 py-3.5 transition-colors ${
                      active ? 'bg-[#F5F3FF]' : 'hover:bg-[#F8F7FC]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3 mb-1">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#0F172A] truncate">
                          {email.subject}
                        </p>
                        <p className="text-xs text-[#64748B] truncate mt-0.5">
                          {email.sender} · {email.senderEmail}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className={`text-xs font-semibold ${classTextColor(email.classification)}`}>
                          {email.classification}
                        </p>
                        <p className="text-xs text-[#64748B] tabular-nums mt-0.5">
                          Score {email.importanceScore}
                        </p>
                      </div>
                    </div>
                    <p className="text-xs text-[#475569] line-clamp-2 mt-1.5">
                      {email.aiSummary || email.bodyPreview}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-2 text-xs text-[#64748B]">
                      <span className="tabular-nums">
                        {new Date(email.receivedAt).toLocaleString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      {email.attachments.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            <Paperclip className="w-3 h-3" />
                            {email.attachments.length} attachment{email.attachments.length > 1 ? 's' : ''}
                          </span>
                        </>
                      )}
                      {email.spamSignals.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#B45309] font-medium">
                            {email.spamSignals.length} risk indicator{email.spamSignals.length > 1 ? 's' : ''}
                          </span>
                        </>
                      )}
                      {email.userCorrected && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#6D28D9] font-medium">Corrected by you</span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="px-4 py-3 border-t border-[#E4E1EE] flex items-center justify-between text-xs text-[#64748B]">
              <span className="tabular-nums">
                Page {currentPage} of {totalPages} · {filtered.length} emails
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded border border-[#E4E1EE] hover:bg-[#F3F0FA] disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1 rounded border border-[#E4E1EE] hover:bg-[#F3F0FA] disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Selected Email Detail Panel */}
        {selectedEmail && (
          <div className="lg:col-span-6 bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className={`text-xs font-semibold mb-1 ${classTextColor(selectedEmail.classification)}`}>
                  {selectedEmail.classification} · Importance {selectedEmail.importanceScore}/100 · Urgency{' '}
                  {selectedEmail.urgency}
                </p>
                <h2 className="text-lg font-bold text-[#0F172A] leading-snug break-words">
                  {selectedEmail.subject}
                </h2>
                <p className="text-xs text-[#64748B] mt-1 break-words">
                  From <span className="font-medium text-[#334155]">{selectedEmail.sender}</span> &lt;
                  {selectedEmail.senderEmail}&gt;
                </p>
                <p className="text-xs text-[#64748B] mt-0.5 tabular-nums">
                  {new Date(selectedEmail.receivedAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectEmail(null)}
                aria-label="Close email details"
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F3F0FA] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* AI Analysis Summary */}
            <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#6D28D9]">AI Analysis</p>
                <span className="text-xs text-[#64748B]">
                  {selectedEmail.aiStatus === 'analyzed' ? 'Gemini analyzed' : selectedEmail.aiStatus}
                </span>
              </div>
              <p className="text-sm text-[#0F172A] leading-relaxed">
                {selectedEmail.aiSummary || 'No AI summary generated yet.'}
              </p>
              {selectedEmail.reason && (
                <p className="text-xs text-[#475569]">
                  <span className="font-semibold text-[#334155]">Why:</span> {selectedEmail.reason}
                </p>
              )}
              {selectedEmail.actionRequired && (
                <p className="text-xs text-[#475569]">
                  <span className="font-semibold text-[#334155]">Action:</span> {selectedEmail.actionRequired}
                </p>
              )}
              {selectedEmail.deadline && (
                <p className="text-xs text-[#DC2626] font-medium">
                  Deadline: {selectedEmail.deadline}
                </p>
              )}
            </div>

            {/* Spam / Phishing Signals */}
            {(selectedEmail.isSpam || selectedEmail.spamSignals.length > 0) && (
              <div className="p-4 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] space-y-2">
                <p className="text-xs font-semibold text-[#92400E] flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4" />
                  Spam &amp; Phishing Indicators (Risk {selectedEmail.spamScore}/100)
                </p>
                <ul className="space-y-1 text-xs text-[#78350F] list-disc pl-4">
                  {selectedEmail.spamSignals.map((sig, i) => (
                    <li key={i}>{sig}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Attachment Metadata */}
            {selectedEmail.attachments.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#334155]">Attachments (metadata only)</p>
                <div className="divide-y divide-[#E4E1EE] border border-[#E4E1EE] rounded-lg">
                  {selectedEmail.attachments.map((att, idx) => (
                    <div key={idx} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-[#0F172A] flex items-center gap-1.5">
                        {att.risky ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
                        ) : (
                          <Paperclip className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                        )}
                        {att.filename}
                      </span>
                      <span className={`shrink-0 tabular-nums ${att.risky ? 'text-[#DC2626] font-medium' : 'text-[#64748B]'}`}>
                        {att.risky ? att.riskReason || 'Risky' : `${Math.round(att.size / 1024)} KB`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Safe Plain-Text Body */}
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[#334155]">Message Content (safe text view)</p>
              <div className="max-h-60 overflow-y-auto p-3.5 rounded-lg bg-[#F8F7FC] border border-[#E4E1EE] text-xs text-[#334155] whitespace-pre-wrap leading-relaxed break-words">
                {selectedEmail.bodyText || selectedEmail.bodyPreview || 'No text content stored (privacy setting).'}
              </div>
            </div>

            {/* Correction & Action Controls */}
            <div className="pt-2 border-t border-[#E4E1EE] space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="override-class" className="text-xs font-medium text-[#475569]">
                  Correct classification:
                </label>
                <select
                  id="override-class"
                  value={selectedEmail.classification}
                  onChange={(e) =>
                    onOverrideClassification(selectedEmail, e.target.value as EmailClassification)
                  }
                  className="px-2.5 py-1.5 rounded-lg border border-[#E4E1EE] text-xs text-[#0F172A] bg-white"
                >
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="IMPORTANT">IMPORTANT</option>
                  <option value="NORMAL">NORMAL</option>
                  <option value="PROMOTIONS">PROMOTIONS</option>
                  <option value="SPAM">SPAM</option>
                </select>
                {selectedEmail.userCorrected && (
                  <span className="inline-flex items-center gap-1 text-xs text-[#15803D]">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Saved
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {selectedEmail.classification !== 'SPAM' ? (
                  <button
                    type="button"
                    onClick={() => onOverrideClassification(selectedEmail, 'SPAM')}
                    className="px-3 py-1.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] text-xs font-medium hover:bg-[#FEE2E2] transition-colors whitespace-nowrap"
                  >
                    Mark as Spam
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOverrideClassification(selectedEmail, 'IMPORTANT')}
                    className="px-3 py-1.5 rounded-lg border border-[#DDD6FE] bg-[#F5F3FF] text-[#6D28D9] text-xs font-medium hover:bg-[#EDE9FE] transition-colors whitespace-nowrap"
                  >
                    Not Spam · Mark Important
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onReanalyze(selectedEmail)}
                  disabled={reanalyzingId === selectedEmail.emailId}
                  className="px-3 py-1.5 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap disabled:opacity-60"
                >
                  {reanalyzingId === selectedEmail.emailId ? 'Analyzing...' : 'Re-analyze with AI'}
                </button>

                {!selectedEmail.isSpam &&
                  selectedEmail.classification !== 'SPAM' &&
                  selectedEmail.classification !== 'PROMOTIONS' && (
                    <button
                      type="button"
                      onClick={() => onManualWhatsAppAlert(selectedEmail)}
                      disabled={sendingAlertId === selectedEmail.emailId}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap disabled:opacity-60"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {sendingAlertId === selectedEmail.emailId ? 'Sending...' : 'Send WhatsApp Alert'}
                    </button>
                  )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
