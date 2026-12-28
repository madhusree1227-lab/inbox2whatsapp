import { useState, type FormEvent } from 'react';
import {
  ShieldCheck,
  MailCheck,
  QrCode,
  Lock,
  Eye,
  EyeOff,
  CheckCircle2,
  RefreshCw,
  LogOut,
} from 'lucide-react';
import { GoogleSignInButton } from './GoogleSignInButton';

type AuthMode = 'signin' | 'register' | 'reset';

interface SignedOutViewProps {
  onGoogleSignIn: () => Promise<void>;
  onEmailSignIn: (email: string, password: string) => Promise<void>;
  onEmailRegister: (name: string, email: string, password: string) => Promise<void>;
  onPasswordReset: (email: string) => Promise<void>;
  isSigningIn: boolean;
  notice: string | null;
  infoNotice?: string | null;
  unverifiedEmail?: string | null;
  onResendVerification?: () => Promise<void>;
  onCheckVerification?: () => Promise<void>;
  onLogoutUnverified?: () => Promise<void>;
  onOpenPrivacy: () => void;
}

const HERO_IMAGE = '/src/assets/images/inbox_flow_hero_1798089428113.jpg';

export function SignedOutView({
  onGoogleSignIn,
  onEmailSignIn,
  onEmailRegister,
  onPasswordReset,
  isSigningIn,
  notice,
  infoNotice,
  unverifiedEmail,
  onResendVerification,
  onCheckVerification,
  onLogoutUnverified,
  onOpenPrivacy,
}: SignedOutViewProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const [mode, setMode] = useState<AuthMode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [resetSentEmail, setResetSentEmail] = useState<string | null>(null);
  const [verifyingBusy, setVerifyingBusy] = useState(false);

  const activeError = formError || notice;

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setFormError(null);
    setResetSentEmail(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setResetSentEmail(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('Enter a valid email address.');
      return;
    }

    if (mode === 'reset') {
      await onPasswordReset(trimmedEmail);
      setResetSentEmail(trimmedEmail);
      return;
    }

    if (password.length < 6) {
      setFormError('Password must be at least 6 characters.');
      return;
    }

    if (mode === 'register') {
      if (!name.trim()) {
        setFormError('Enter your name to create an account.');
        return;
      }
      if (password !== confirmPassword) {
        setFormError('Passwords do not match.');
        return;
      }
      await onEmailRegister(name.trim(), trimmedEmail, password);
      return;
    }

    await onEmailSignIn(trimmedEmail, password);
  };

  const handleCheckVerificationClick = async () => {
    if (!onCheckVerification) return;
    setVerifyingBusy(true);
    try {
      await onCheckVerification();
    } finally {
      setVerifyingBusy(false);
    }
  };

  const handleResendClick = async () => {
    if (!onResendVerification) return;
    setVerifyingBusy(true);
    try {
      await onResendVerification();
    } finally {
      setVerifyingBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F7FC] text-[#0F172A] flex flex-col">
      {/* 3-zone top bar */}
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
              Data Isolation
            </a>
            <a
              href="/privacy"
              onClick={(e) => {
                e.preventDefault();
                onOpenPrivacy();
              }}
              className="hover:text-[#6D28D9] transition-colors whitespace-nowrap shrink-0"
            >
              Privacy Policy
            </a>
          </nav>

          {unverifiedEmail ? (
            <button
              type="button"
              onClick={() => void onLogoutUnverified?.()}
              className="px-4 py-2 rounded-lg border border-[#E4E1EE] text-sm font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors whitespace-nowrap shrink-0"
            >
              Sign out
            </button>
          ) : (
            <button
              type="button"
              onClick={() => switchMode(mode === 'register' ? 'signin' : 'register')}
              className="px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap shrink-0"
            >
              {mode === 'register' ? 'Sign in' : 'Create Account'}
            </button>
          )}
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* Hero Split */}
        <section className="max-w-6xl mx-auto px-6 pt-10 pb-14 lg:pt-16 lg:pb-18">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-sm font-medium text-[#6D28D9] mb-3">
                Multi-User Smart Email Monitoring &amp; WhatsApp Alerts
              </p>
              <h1 className="text-3xl sm:text-4xl lg:text-[42px] font-bold tracking-tight leading-[1.12] text-[#0F172A] mb-4">
                Your Important Emails, Delivered to WhatsApp.
              </h1>
              <p className="text-base text-[#475569] leading-relaxed max-w-xl mb-6">
                Create your private workspace, link your own Gmail inbox with read-only OAuth, scan your personal WhatsApp QR code, and customize your recipient number.
              </p>

              {/* Auth Card or Verification Pending Card */}
              <div className="bg-white border border-[#E4E1EE] rounded-2xl p-6 shadow-sm max-w-md w-full">
                {unverifiedEmail ? (
                  <div className="space-y-4">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center shrink-0">
                        <MailCheck className="w-5 h-5" />
                      </div>
                      <div>
                        <h2 className="text-base font-semibold text-[#0F172A]">
                          Verify your email address
                        </h2>
                        <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                          We sent a verification link to <strong className="text-[#0F172A]">{unverifiedEmail}</strong>. Open the link in your inbox, then continue below.
                        </p>
                      </div>
                    </div>

                    {activeError && (
                      <div
                        role="alert"
                        className="p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]"
                      >
                        {activeError}
                      </div>
                    )}

                    {infoNotice && (
                      <div className="p-3 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534]">
                        {infoNotice}
                      </div>
                    )}

                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={handleCheckVerificationClick}
                        disabled={verifyingBusy}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors disabled:opacity-60"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        {verifyingBusy ? 'Checking...' : "I've verified my email — Continue"}
                      </button>
                      <button
                        type="button"
                        onClick={handleResendClick}
                        disabled={verifyingBusy}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-[#E4E1EE] text-xs font-medium text-[#334155] hover:bg-[#F3F0FA] transition-colors disabled:opacity-60"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Resend verification email
                      </button>
                      <button
                        type="button"
                        onClick={() => void onLogoutUnverified?.()}
                        disabled={verifyingBusy}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs font-medium text-[#64748B] hover:text-[#0F172A]"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        Use a different account
                      </button>
                    </div>

                    <p className="text-[11px] text-[#64748B] text-center pt-1">
                      Need help? Contact{' '}
                      <a
                        href="mailto:inbox2whatsapp.support@gmail.com"
                        className="font-medium text-[#6D28D9] hover:underline"
                      >
                        inbox2whatsapp.support@gmail.com
                      </a>
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Auth Mode Tabs */}
                    <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE]" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'signin'}
                        onClick={() => switchMode('signin')}
                        className={`py-1.5 px-2 rounded-lg text-xs font-semibold transition-colors ${
                          mode === 'signin'
                            ? 'bg-white text-[#6D28D9] shadow-xs border border-[#E4E1EE]'
                            : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        Sign In
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'register'}
                        onClick={() => switchMode('register')}
                        className={`py-1.5 px-2 rounded-lg text-xs font-semibold transition-colors ${
                          mode === 'register'
                            ? 'bg-white text-[#6D28D9] shadow-xs border border-[#E4E1EE]'
                            : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        Register
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'reset'}
                        onClick={() => switchMode('reset')}
                        className={`py-1.5 px-2 rounded-lg text-xs font-semibold transition-colors ${
                          mode === 'reset'
                            ? 'bg-white text-[#6D28D9] shadow-xs border border-[#E4E1EE]'
                            : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        Reset Password
                      </button>
                    </div>

                    {activeError && (
                      <div
                        role="alert"
                        className="p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]"
                      >
                        {activeError}
                      </div>
                    )}

                    {(infoNotice || resetSentEmail) && !activeError && (
                      <div className="p-3 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534]">
                        {infoNotice ||
                          `If an account exists for ${resetSentEmail}, a password reset link has been sent to your email.`}
                      </div>
                    )}

                    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3" noValidate>
                      {mode === 'register' && (
                        <div>
                          <label htmlFor="auth-name" className="block text-xs font-medium text-[#334155] mb-1">
                            Full name
                          </label>
                          <input
                            id="auth-name"
                            type="text"
                            autoComplete="name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="Alex Rivera"
                            disabled={isSigningIn}
                            className="w-full px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#6D28D9] focus:outline-none"
                          />
                        </div>
                      )}

                      <div>
                        <label htmlFor="auth-email" className="block text-xs font-medium text-[#334155] mb-1">
                          Email address
                        </label>
                        <input
                          id="auth-email"
                          type="email"
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="you@example.com"
                          disabled={isSigningIn}
                          className="w-full px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#6D28D9] focus:outline-none"
                        />
                      </div>

                      {mode !== 'reset' && (
                        <div>
                          <label htmlFor="auth-password" className="block text-xs font-medium text-[#334155] mb-1">
                            Password
                          </label>
                          <div className="relative">
                            <input
                              id="auth-password"
                              type={showPassword ? 'text' : 'password'}
                              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              placeholder="At least 6 characters"
                              disabled={isSigningIn}
                              className="w-full pl-3 pr-9 py-2 rounded-lg border border-[#E4E1EE] text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#6D28D9] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword((prev) => !prev)}
                              aria-label={showPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
                            >
                              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                          </div>
                        </div>
                      )}

                      {mode === 'register' && (
                        <div>
                          <label htmlFor="auth-confirm" className="block text-xs font-medium text-[#334155] mb-1">
                            Confirm password
                          </label>
                          <input
                            id="auth-confirm"
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            placeholder="Re-enter password"
                            disabled={isSigningIn}
                            className="w-full px-3 py-2 rounded-lg border border-[#E4E1EE] text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#6D28D9] focus:outline-none"
                          />
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={isSigningIn}
                        className="w-full py-2.5 px-4 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors disabled:opacity-60"
                      >
                        {isSigningIn
                          ? 'Please wait...'
                          : mode === 'register'
                          ? 'Create Account'
                          : mode === 'reset'
                          ? 'Send Password Reset Email'
                          : 'Sign In'}
                      </button>
                    </form>

                    {mode !== 'reset' && (
                      <>
                        <div className="relative flex items-center py-1">
                          <div className="flex-grow border-t border-[#E4E1EE]" />
                          <span className="shrink mx-3 text-[11px] font-medium text-[#64748B]">or</span>
                          <div className="flex-grow border-t border-[#E4E1EE]" />
                        </div>

                        <div className="flex justify-center">
                          <GoogleSignInButton
                            onClick={() => void onGoogleSignIn()}
                            loading={isSigningIn}
                            label="Continue with Google"
                          />
                        </div>
                      </>
                    )}

                    <p className="text-[11px] text-[#64748B] text-center pt-1 leading-relaxed">
                      Review how your Gmail and WhatsApp data are handled in our{' '}
                      <a
                        href="/privacy"
                        onClick={(e) => {
                          e.preventDefault();
                          onOpenPrivacy();
                        }}
                        className="font-medium text-[#6D28D9] hover:underline"
                      >
                        Privacy Policy
                      </a>
                      . Support:{' '}
                      <a
                        href="mailto:inbox2whatsapp.support@gmail.com"
                        className="font-medium text-[#6D28D9] hover:underline"
                      >
                        inbox2whatsapp.support@gmail.com
                      </a>
                    </p>
                  </div>
                )}
              </div>

              <div className="mt-5 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-x-3 gap-y-1 text-xs text-[#64748B]">
                <span>Isolated multi-user accounts</span>
                <span aria-hidden="true" className="hidden sm:inline">·</span>
                <span>Read-only Gmail OAuth</span>
                <span aria-hidden="true" className="hidden sm:inline">·</span>
                <span>Independent WhatsApp QR per user</span>
              </div>
            </div>

            <div className="lg:col-span-6 flex">
              <div className="w-full rounded-2xl overflow-hidden border border-[#E4E1EE] bg-white flex items-center justify-center min-h-[280px] lg:min-h-[430px]">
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
                01. Per-User Gmail OAuth
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                Each user connects their own Gmail inbox with read-only OAuth. Incremental history sync fetches new messages cleanly for your account only.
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
                03. Isolated WhatsApp QR
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                Every user links their own WhatsApp account via an independent QR session and chooses their own recipient WhatsApp number.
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
                Tenant Isolation &amp; Privacy First
              </div>
              <h2 className="text-xl font-semibold text-[#0F172A] mb-2">
                Strictly isolated per authenticated user.
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                Your emails, AI summaries, push subscriptions, and WhatsApp session directories are keyed by your verified Firebase UID and never shared across accounts.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <a
                  href="/privacy"
                  onClick={(e) => {
                    e.preventDefault();
                    onOpenPrivacy();
                  }}
                  className="font-medium text-[#6D28D9] hover:underline"
                >
                  Read our full Privacy Policy
                </a>
                <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                <a
                  href="mailto:inbox2whatsapp.support@gmail.com"
                  className="font-medium text-[#6D28D9] hover:underline"
                >
                  inbox2whatsapp.support@gmail.com
                </a>
              </div>
            </div>
            <div className="md:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-6 text-sm">
              <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE]">
                <p className="font-semibold text-[#0F172A] mb-1">In-memory Gmail tokens</p>
                <p className="text-[#64748B] leading-relaxed">
                  Google OAuth access tokens remain in browser memory only and are never saved in Firestore or localStorage.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-[#F8F7FC] border border-[#E4E1EE]">
                <p className="font-semibold text-[#0F172A] mb-1">Isolated WhatsApp storage</p>
                <p className="text-[#64748B] leading-relaxed">
                  Each user's WhatsApp LocalAuth credentials live in their own persisted session folder enforced by server-verified tokens.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E4E1EE] bg-[#F8F7FC]">
        <div className="max-w-6xl mx-auto px-6 py-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#64748B]">
          <span>inBox2Whatsapp — Multi-User AI Email to WhatsApp SaaS</span>
          <div className="flex flex-wrap items-center gap-4">
            <span>
              Support:{' '}
              <a
                href="mailto:inbox2whatsapp.support@gmail.com"
                className="font-medium text-[#6D28D9] hover:underline"
              >
                inbox2whatsapp.support@gmail.com
              </a>
            </span>
            <span aria-hidden="true">·</span>
            <a
              href="/privacy"
              onClick={(e) => {
                e.preventDefault();
                onOpenPrivacy();
              }}
              className="font-medium text-[#6D28D9] hover:underline"
            >
              Privacy Policy
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
