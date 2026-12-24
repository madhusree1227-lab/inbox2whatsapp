import { useState } from 'react';
import { ShieldCheck, MailCheck, QrCode, ArrowRight, Lock } from 'lucide-react';
import { GoogleSignInButton } from './GoogleSignInButton';

interface SignedOutViewProps {
  onSignIn: () => void;
  isSigningIn: boolean;
  notice: string | null;
  returningUserEmail?: string | null;
}

const HERO_IMAGE = '/src/assets/images/inbox_flow_hero_1798089428113.jpg';

export function SignedOutView({
  onSignIn,
  isSigningIn,
  notice,
  returningUserEmail,
}: SignedOutViewProps) {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <div className="min-h-screen bg-[#F8F7FC] text-[#0F172A] flex flex-col">
      {/* 3-zone top bar contract */}
      <header className="w-full bg-white border-b border-[#E4E1EE] sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            inBox2<span className="text-[#6D28D9]">Whatsapp</span>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#475569]">
            <a href="#workflow" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">
              How it works
            </a>
            <a href="#whatsapp-qr" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">
              Personal WhatsApp
            </a>
            <a href="#privacy" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">
              Privacy
            </a>
          </nav>

          <button
            type="button"
            onClick={onSignIn}
            disabled={isSigningIn}
            className="px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {isSigningIn ? 'Connecting...' : 'Sign in'}
          </button>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* Hero Split */}
        <section className="max-w-6xl mx-auto px-6 pt-12 pb-16 lg:pt-20 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-sm font-medium text-[#6D28D9] mb-4">
                Smart Email Monitoring &amp; WhatsApp Alerts
              </p>
              <h1 className="text-4xl lg:text-[46px] font-bold tracking-tight leading-[1.12] text-[#0F172A] mb-5">
                Your Important Emails, Delivered to WhatsApp.
              </h1>
              <p className="text-base lg:text-[17px] text-[#475569] leading-relaxed max-w-xl mb-8">
                Connect your real Gmail inbox with read-only permission. Gemini AI classifies every message, filters phishing and spam, and forwards concise summaries for urgent emails to your personal WhatsApp via Web QR linking.
              </p>

              {returningUserEmail && (
                <div className="mb-5 p-3.5 rounded-xl bg-[#EDE9FE]/70 border border-[#DDD6FE] text-sm text-[#4C1D95]">
                  Signed in as <span className="font-semibold">{returningUserEmail}</span>. Re-authorize Gmail access to resume inbox synchronization.
                </div>
              )}

              {notice && (
                <div
                  role="alert"
                  className="mb-5 p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]"
                >
                  {notice}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-4">
                <GoogleSignInButton
                  onClick={onSignIn}
                  loading={isSigningIn}
                  label={returningUserEmail ? 'Reconnect Gmail with Google' : 'Sign in with Google'}
                />
                <a
                  href="#workflow"
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-[#475569] hover:text-[#0F172A] px-2 py-2 transition-colors whitespace-nowrap"
                >
                  See workflow
                  <ArrowRight className="w-4 h-4" />
                </a>
              </div>

              <div className="mt-7 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-x-3 gap-y-1 text-xs text-[#64748B]">
                <span>Read-only Gmail permission</span>
                <span aria-hidden="true" className="hidden sm:inline">·</span>
                <span>No Gmail passwords stored</span>
                <span aria-hidden="true" className="hidden sm:inline">·</span>
                <span>No WhatsApp Business API</span>
              </div>
            </div>

            <div className="lg:col-span-6 flex">
              <div className="w-full rounded-2xl overflow-hidden border border-[#E4E1EE] bg-white flex items-center justify-center min-h-[280px] lg:min-h-[380px]">
                {!imageFailed ? (
                  <img
                    src={HERO_IMAGE}
                    alt="Minimalist frosted glass envelopes beside a matte white smartphone symbolizing calm email triage to WhatsApp"
                    referrerPolicy="no-referrer"
                    onError={() => setImageFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-[#F5F3FF] via-white to-[#EDE9FE] flex flex-col items-center justify-center p-10 text-center">
                    <MailCheck className="w-12 h-12 text-[#6D28D9] mb-3" />
                    <p className="text-sm font-medium text-[#334155]">inBox2Whatsapp</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 3-Column Feature Strip below the hero split */}
          <div
            id="workflow"
            className="mt-16 pt-12 border-t border-[#E4E1EE] grid grid-cols-1 md:grid-cols-3 gap-8"
          >
            <div>
              <div className="w-10 h-10 rounded-xl bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center mb-4">
                <MailCheck className="w-5 h-5" />
              </div>
              <h2 className="text-base font-semibold text-[#0F172A] mb-2">
                01. Live Gmail Sync
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                Uses incremental Gmail history synchronization to fetch new inbox messages with full sender details, timestamps, and attachment metadata.
              </p>
            </div>

            <div>
              <div className="w-10 h-10 rounded-xl bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center mb-4">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h2 className="text-base font-semibold text-[#0F172A] mb-2">
                02. AI Triage &amp; Spam Guard
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                Gemini classifies each email into Critical, Important, Normal, Promotions, or Spam and flags phishing links and risky attachments before any alert fires.
              </p>
            </div>

            <div id="whatsapp-qr">
              <div className="w-10 h-10 rounded-xl bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center mb-4">
                <QrCode className="w-5 h-5" />
              </div>
              <h2 className="text-base font-semibold text-[#0F172A] mb-2">
                03. Personal WhatsApp QR
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                Links your personal WhatsApp account via Web QR authentication through the included persistent Node.js worker. Spam and promos are never sent.
              </p>
            </div>
          </div>
        </section>

        {/* Privacy & Architecture Band */}
        <section id="privacy" className="bg-white border-t border-[#E4E1EE]">
          <div className="max-w-6xl mx-auto px-6 py-12 grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
            <div className="md:col-span-5">
              <div className="inline-flex items-center gap-2 text-sm font-medium text-[#6D28D9] mb-2">
                <Lock className="w-4 h-4" />
                Privacy &amp; Honesty First
              </div>
              <h2 className="text-xl font-semibold text-[#0F172A] mb-2">
                Zero simulated data, zero hidden secrets.
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                Your dashboard only displays real emails synchronized from your connected Gmail account and confirmed WhatsApp Web deliveries.
              </p>
            </div>
            <div className="md:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-6 text-sm">
              <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE]">
                <p className="font-semibold text-[#0F172A] mb-1">In-memory access tokens</p>
                <p className="text-[#64748B] leading-relaxed">
                  Google access tokens remain in browser memory only and are never saved in Firestore or localStorage.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE]">
                <p className="font-semibold text-[#0F172A] mb-1">User-isolated storage</p>
                <p className="text-[#64748B] leading-relaxed">
                  Each user's classifications, settings, and delivery logs are strictly isolated in Firestore by authenticated UID.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E4E1EE] bg-[#F8F7FC]">
        <div className="max-w-6xl mx-auto px-6 py-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#64748B]">
          <span>inBox2Whatsapp — AI-Powered Email to Personal WhatsApp Automation</span>
          <span>Requires persistent whatsapp-web.js worker for QR linking</span>
        </div>
      </footer>
    </div>
  );
}
