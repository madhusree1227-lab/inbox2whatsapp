import { ArrowLeft, Lock, Mail, QrCode, Bell, ShieldCheck, Trash2, Server } from 'lucide-react';

interface PrivacyPolicyViewProps {
  isSignedIn: boolean;
  onBackToApp: () => void;
}

const EFFECTIVE_DATE = 'December 27, 2026';
const LAST_UPDATED_DATE = 'December 27, 2026';
const PUBLIC_POLICY_URL = 'https://inbox2whatsapp-production.up.railway.app/privacy';
const SUPPORT_EMAIL = 'inbox2whatsapp.support@gmail.com';

const TOC_ITEMS = [
  { id: 'overview', label: '01. Overview & Public Access' },
  { id: 'information-collected', label: '02. Information We Collect' },
  { id: 'how-we-use', label: '03. How Information Is Used' },
  { id: 'gmail-oauth', label: '04. Gmail OAuth & Token Handling' },
  { id: 'storage-security', label: '05. Storage, Security & Retention' },
  { id: 'third-parties', label: '06. Third-Party Service Providers' },
  { id: 'disconnect-delete', label: '07. Disconnect & Data Deletion' },
  { id: 'contact', label: '08. Policy Updates & Contact' },
];

export function PrivacyPolicyView({ isSignedIn, onBackToApp }: PrivacyPolicyViewProps) {
  return (
    <div className="min-h-screen bg-[#F8F7FC] text-[#0F172A] flex flex-col">
      {/* 3-zone sticky top bar matching the application's purple brand */}
      <header className="w-full bg-white border-b border-[#E4E1EE] sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onBackToApp();
            }}
            className="text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            inBox2<span className="text-[#6D28D9]">Whatsapp</span>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#475569]" aria-label="Privacy sections">
            <a href="#information-collected" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">
              Data Collected
            </a>
            <a href="#gmail-oauth" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">
              Gmail &amp; Tokens
            </a>
            <a href="#storage-security" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">
              Storage &amp; Sharing
            </a>
            <a href="#disconnect-delete" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">
              Deletion Rights
            </a>
          </nav>

          <button
            type="button"
            onClick={onBackToApp}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#6D28D9] text-white text-sm font-medium hover:bg-[#5B21B6] transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            {isSignedIn ? 'Back to Workspace' : 'Back to Sign In'}
          </button>
        </div>
      </header>

      <main className="flex-1">
        {/* Header Hero Band */}
        <section className="bg-white border-b border-[#E4E1EE]">
          <div className="max-w-6xl mx-auto px-6 py-10 lg:py-12">
            <p className="text-sm font-medium text-[#6D28D9] mb-2">
              inBox2Whatsapp Legal &amp; Data Practices
            </p>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#0F172A] mb-3 max-w-3xl">
              Privacy Policy
            </h1>
            <p className="text-base text-[#475569] leading-relaxed max-w-3xl mb-5">
              This Privacy Policy explains how inBox2Whatsapp collects, uses, stores, isolates, and deletes your information when you connect your Gmail inbox, WhatsApp Web session, and notification preferences.
            </p>
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-x-3 gap-y-1 text-xs text-[#64748B] tabular-nums">
              <span>Effective Date: {EFFECTIVE_DATE}</span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span>Last Updated: {LAST_UPDATED_DATE}</span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span className="break-all">Public URL: {PUBLIC_POLICY_URL}</span>
            </div>
          </div>
        </section>

        {/* Main 2-Column Editorial Layout */}
        <section className="max-w-6xl mx-auto px-6 py-10 lg:py-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
            {/* Sticky Quick Navigation & Key Facts */}
            <aside className="lg:col-span-4 lg:sticky lg:top-24 space-y-6">
              <div className="bg-white border border-[#E4E1EE] rounded-xl p-5">
                <h2 className="text-sm font-semibold text-[#0F172A] mb-3">On this page</h2>
                <nav className="space-y-1.5" aria-label="Privacy Policy contents">
                  {TOC_ITEMS.map((item) => (
                    <a
                      key={item.id}
                      href={`#${item.id}`}
                      className="block py-1.5 px-2.5 rounded-lg text-xs font-medium text-[#475569] hover:bg-[#F3F0FA] hover:text-[#6D28D9] transition-colors"
                    >
                      {item.label}
                    </a>
                  ))}
                </nav>
              </div>

              <div className="bg-white border border-[#E4E1EE] rounded-xl p-5 space-y-3 text-xs text-[#475569]">
                <div className="flex items-center gap-2 text-[#6D28D9] font-semibold text-sm">
                  <Lock className="w-4 h-4 shrink-0" />
                  Privacy Implementation Summary
                </div>
                <ul className="space-y-2 leading-relaxed">
                  <li>
                    <strong className="text-[#0F172A]">Gmail scope:</strong> Read-only access (
                    <code className="font-mono text-[11px] bg-[#F3F0FA] px-1 py-0.5 rounded text-[#5B21B6]">
                      gmail.readonly
                    </code>
                    ) only.
                  </li>
                  <li>
                    <strong className="text-[#0F172A]">OAuth tokens:</strong> Kept strictly in browser JavaScript memory; never persisted to Firestore or localStorage.
                  </li>
                  <li>
                    <strong className="text-[#0F172A]">Tenant isolation:</strong> All user records, alerts, and WhatsApp session folders are keyed to your verified Firebase user ID.
                  </li>
                  <li>
                    <strong className="text-[#0F172A]">Data control:</strong> Toggle full-body storage off by default, redact card/OTP snippets, disconnect integrations, or delete data in Settings.
                  </li>
                </ul>
              </div>
            </aside>

            {/* Policy Content */}
            <article className="lg:col-span-8 bg-white border border-[#E4E1EE] rounded-xl divide-y divide-[#E4E1EE]">
              {/* 01 */}
              <div id="overview" className="p-6 sm:p-8 scroll-mt-24 space-y-3">
                <h2 className="text-xl font-bold text-[#0F172A]">01. Overview &amp; Scope</h2>
                <p className="text-sm text-[#334155] leading-relaxed">
                  inBox2Whatsapp is a multi-user SaaS web application that monitors your authorized Gmail inbox, classifies emails by importance and spam/phishing risk, and delivers important email notifications to your chosen WhatsApp recipient number as well as browser/in-app alerts.
                </p>
                <p className="text-sm text-[#334155] leading-relaxed">
                  This Privacy Policy applies to all visitors, registered users, and connected accounts using inBox2Whatsapp and is publicly accessible without signing in at{' '}
                  <a href="/privacy" className="text-[#6D28D9] font-medium hover:underline">
                    {PUBLIC_POLICY_URL}
                  </a>
                  .
                </p>
              </div>

              {/* 02 */}
              <div id="information-collected" className="p-6 sm:p-8 scroll-mt-24 space-y-5">
                <h2 className="text-xl font-bold text-[#0F172A]">02. Information We Collect</h2>
                <p className="text-sm text-[#334155] leading-relaxed">
                  We collect only the information needed to authenticate your private workspace, synchronize and classify your emails, operate your personal WhatsApp Web session, and honor your notification settings.
                </p>

                <div className="space-y-4">
                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-1.5">
                    <h3 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#6D28D9]" />
                      Account and Authentication Information
                    </h3>
                    <p className="text-xs sm:text-sm text-[#475569] leading-relaxed">
                      When you register with Email/Password or sign in with Google via Firebase Authentication, we process your verified email address, display name, Firebase unique user ID (<code className="font-mono text-[11px]">uid</code>), email verification status, and optional Google profile photo URL. Your password for Email/Password accounts is handled directly by Firebase Authentication and is never stored in plain text by our application database.
                    </p>
                  </div>

                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-1.5">
                    <h3 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <Mail className="w-4 h-4 text-[#6D28D9]" />
                      Gmail Information Accessed After User Authorization
                    </h3>
                    <p className="text-xs sm:text-sm text-[#475569] leading-relaxed">
                      After you explicitly authorize read-only Gmail access, our synchronization API reads your Gmail email address, total message/thread counts, Gmail sync checkpoint (<code className="font-mono text-[11px]">historyId</code>), and recent/new message details: message ID, thread ID, sender name and email, recipient header, subject, timestamp, text snippet/preview, plain-text or HTML-derived message text (for AI triage), URL/header spam-heuristic indicators, and attachment metadata (filename, MIME type, byte size, and risky-extension flags). We do not download or store binary attachment files.
                    </p>
                  </div>

                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-1.5">
                    <h3 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <QrCode className="w-4 h-4 text-[#6D28D9]" />
                      WhatsApp Session and Recipient Number Information
                    </h3>
                    <p className="text-xs sm:text-sm text-[#475569] leading-relaxed">
                      When you link your personal WhatsApp account by scanning a QR code, our isolated WhatsApp worker (<code className="font-mono text-[11px]">whatsapp-web.js</code> with <code className="font-mono text-[11px]">LocalAuth</code>) stores your linked WhatsApp Web browser session files on its dedicated persistent storage directory keyed to your Firebase user ID. In Firestore, we store connection status metadata only (connection status, linked display name, linked phone number, connection timestamps, and last error)—never your WhatsApp cryptographic keys or full WhatsApp chat history. We also store your configured <strong>Recipient WhatsApp Number</strong> (or blank for self-chat) and a log of WhatsApp alert messages sent or attempted by the app.
                    </p>
                  </div>

                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-1.5">
                    <h3 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <Bell className="w-4 h-4 text-[#6D28D9]" />
                      Notification Preferences and Browser Push Subscriptions
                    </h3>
                    <p className="text-xs sm:text-sm text-[#475569] leading-relaxed">
                      We store your chosen alert toggles (Critical, Important, Normal, Promotions, Auto-send), quiet-hours schedule, sync interval and max email count, AI importance threshold and summary length, privacy controls (full-body storage and card/OTP redaction), sound alert presets, up to 30 manual category-correction hints, and in-app alert banners. If you grant browser notification permission and enable Web Push, we store your browser&apos;s push subscription endpoint, <code className="font-mono text-[11px]">p256dh</code> public key, <code className="font-mono text-[11px]">auth</code> secret, and platform label.
                    </p>
                  </div>
                </div>
              </div>

              {/* 03 */}
              <div id="how-we-use" className="p-6 sm:p-8 scroll-mt-24 space-y-3">
                <h2 className="text-xl font-bold text-[#0F172A]">03. How Information Is Used</h2>
                <p className="text-sm text-[#334155] leading-relaxed">
                  Your information is used solely to operate the email-to-WhatsApp monitoring features you configure:
                </p>
                <ul className="list-disc pl-5 space-y-2 text-sm text-[#334155] leading-relaxed">
                  <li>
                    <strong>Authentication &amp; Isolation:</strong> Verify your identity and ensure your emails, settings, and WhatsApp session remain strictly separated from all other users.
                  </li>
                  <li>
                    <strong>Email Triage &amp; Spam Detection:</strong> When you click Sync Now (or enable Auto-sync while the web app is open), synced email headers, attachment metadata, heuristic signals, and up to 8,000 characters of email text are evaluated by server-side Google Gemini AI to classify priority (Critical, Important, Normal, Promotions, or Spam), detect phishing/scam indicators, and generate a short summary, action item, and deadline. Emails classified as Spam or Promotions are never forwarded to WhatsApp.
                  </li>
                  <li>
                    <strong>WhatsApp &amp; Push Alert Delivery:</strong> Qualifying Critical or Important email summaries are formatted and sent through your personal WhatsApp Web worker session to your configured Recipient WhatsApp Number (or your own self-chat), and optional in-app banners, audio chimes, or Web Push notifications are triggered according to your preferences.
                  </li>
                  <li>
                    <strong>Personalized Classification Adjustments:</strong> If you manually override an email&apos;s category, a compact sender/subject hint is saved in your settings to guide future AI classifications for your account only.
                  </li>
                </ul>
              </div>

              {/* 04 */}
              <div id="gmail-oauth" className="p-6 sm:p-8 scroll-mt-24 space-y-3">
                <h2 className="text-xl font-bold text-[#0F172A]">04. Gmail OAuth Permissions &amp; Access Token Handling</h2>
                <p className="text-sm text-[#334155] leading-relaxed">
                  inBox2Whatsapp requests only the Google OAuth read-only Gmail scope:
                </p>
                <p className="text-xs sm:text-sm font-mono bg-[#F8F7FC] rounded-lg px-3.5 py-2.5 text-[#4C1D95] break-all">
                  https://www.googleapis.com/auth/gmail.readonly
                </p>
                <ul className="list-disc pl-5 space-y-2 text-sm text-[#334155] leading-relaxed">
                  <li>
                    <strong>Read-Only Access:</strong> We cannot send emails, delete emails, modify labels, or change your Gmail settings.
                  </li>
                  <li>
                    <strong>Strict In-Memory Token Storage:</strong> Your Google Gmail OAuth access token is held exclusively in browser JavaScript memory during your active browser tab session. It is never written to Cloud Firestore, <code className="font-mono text-[12px]">localStorage</code>, <code className="font-mono text-[12px]">sessionStorage</code>, browser cookies, or server disk.
                  </li>
                  <li>
                    <strong>Session-Scoped Syncing:</strong> Because OAuth tokens are not persisted on our servers, refreshing the page, signing out, or letting the Google OAuth token expire clears the token automatically, and background Gmail syncing stops until you reconnect Gmail in the open app.
                  </li>
                  <li>
                    <strong>Isolated Gmail Linking:</strong> Linking or switching a Gmail account uses an isolated in-memory Firebase OAuth flow (<code className="font-mono text-[12px]">gmailOAuth</code>) so linking a Gmail address never overwrites your primary SaaS login account.
                  </li>
                </ul>
              </div>

              {/* 05 */}
              <div id="storage-security" className="p-6 sm:p-8 scroll-mt-24 space-y-4">
                <h2 className="text-xl font-bold text-[#0F172A]">05. Data Storage, Security &amp; Retention</h2>

                <div className="overflow-x-auto border border-[#E4E1EE] rounded-xl">
                  <table className="w-full text-left text-xs sm:text-sm border-collapse">
                    <thead>
                      <tr className="bg-[#F8F7FC] border-b border-[#E4E1EE] text-[#0F172A]">
                        <th className="py-2.5 px-4 font-semibold">Data Category</th>
                        <th className="py-2.5 px-4 font-semibold">Where Stored</th>
                        <th className="py-2.5 px-4 font-semibold">Retention &amp; Controls</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4E1EE] text-[#475569]">
                      <tr>
                        <td className="py-2.5 px-4 font-medium text-[#0F172A]">Account &amp; Settings</td>
                        <td className="py-2.5 px-4">Cloud Firestore (<code className="font-mono text-[11px]">users</code>, <code className="font-mono text-[11px]">user_settings</code>)</td>
                        <td className="py-2.5 px-4">Kept while account is active; deleted via Settings or support request.</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-medium text-[#0F172A]">Gmail OAuth Access Token</td>
                        <td className="py-2.5 px-4">Browser JavaScript memory only</td>
                        <td className="py-2.5 px-4">Cleared immediately on sign-out, page refresh, or token expiry.</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-medium text-[#0F172A]">Synced Email Metadata &amp; AI Triage</td>
                        <td className="py-2.5 px-4">Cloud Firestore (<code className="font-mono text-[11px]">emails</code>)</td>
                        <td className="py-2.5 px-4">Full email body storage is <strong>off by default</strong>; card/OTP preview redaction is <strong>on by default</strong>.</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-medium text-[#0F172A]">WhatsApp Session Credentials</td>
                        <td className="py-2.5 px-4">Railway worker persistent disk (<code className="font-mono text-[11px]">SESSION_DIR</code>)</td>
                        <td className="py-2.5 px-4">Kept until you click <strong>Logout Device</strong> in Settings or unlink from WhatsApp on your phone.</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-medium text-[#0F172A]">Alerts, Notifications &amp; Push Subscriptions</td>
                        <td className="py-2.5 px-4">Cloud Firestore &amp; server memory cache</td>
                        <td className="py-2.5 px-4">Clearable in Notifications/Settings; push keys removed when disabled or expired.</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="space-y-2.5 text-sm text-[#334155] leading-relaxed">
                  <p>
                    <strong>Implemented Access Controls &amp; Isolation:</strong> Every Firestore collection enforces default-deny security rules requiring a verified user account (<code className="font-mono text-[12px]">email_verified == true</code> for writes) and exact ownership matching (<code className="font-mono text-[12px]">request.auth.uid == userId</code>). Backend API endpoints verify Firebase ID tokens with <code className="font-mono text-[12px]">firebase-admin</code>, reject mismatched user IDs (<code className="font-mono text-[12px]">FORBIDDEN_CROSS_USER</code>), and apply per-user rate limits. Internal worker calls require a shared bearer secret (<code className="font-mono text-[12px]">WHATSAPP_SERVICE_SECRET</code>) and strict <code className="font-mono text-[12px]">userId</code> header/body/query agreement. Worker diagnostic logs hash user IDs and redact bearer secrets and phone numbers.
                  </p>
                  <p>
                    <strong>Your Built-In Privacy Controls:</strong> By default, inBox2Whatsapp does <em>not</em> store full email bodies in Firestore (<code className="font-mono text-[12px]">storeFullBody: false</code>) and automatically masks card-number and OTP/PIN patterns in stored previews (<code className="font-mono text-[12px]">redactSensitivePreview: true</code>). You can adjust both settings under <strong>Settings → Privacy &amp; Data Controls</strong>.
                  </p>
                  <p>
                    <strong>Honest Scope of Security Practices:</strong> Network traffic to the application, Firebase, Google APIs, and the Railway worker uses HTTPS/TLS in transit. Data stored in Cloud Firestore and on Railway persistent volumes relies on Google Cloud/Firebase and Railway platform infrastructure security controls rather than separate end-to-end client encryption. We do not claim third-party security certifications (such as SOC 2 or ISO 27001) or absolute guarantees against outages or unauthorized access. Additionally, WhatsApp connectivity relies on <code className="font-mono text-[12px]">whatsapp-web.js</code>, an unofficial third-party library not endorsed by WhatsApp.
                  </p>
                </div>
              </div>

              {/* 06 */}
              <div id="third-parties" className="p-6 sm:p-8 scroll-mt-24 space-y-3">
                <h2 className="text-xl font-bold text-[#0F172A]">06. Sharing With Service Providers</h2>
                <p className="text-sm text-[#334155] leading-relaxed">
                  We do <strong>not</strong> sell, rent, or share your personal information, email content, or phone numbers with advertisers, data brokers, or unrelated third parties. Data is transmitted only to the service providers strictly necessary to run the features you enable:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-1">
                    <p className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <Server className="w-4 h-4 text-[#6D28D9]" />
                      Google Firebase
                    </p>
                    <p className="text-xs text-[#475569] leading-relaxed">
                      Provides Firebase Authentication (sign-in, email verification, password reset) and Cloud Firestore database storage for your isolated workspace records.
                    </p>
                  </div>
                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-1">
                    <p className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <Mail className="w-4 h-4 text-[#6D28D9]" />
                      Google Gmail &amp; Gemini APIs
                    </p>
                    <p className="text-xs text-[#475569] leading-relaxed">
                      Gmail API reads authorized messages on sync; Gemini API classifies/summarizes synced email text on the server with <code className="font-mono text-[11px]">store: false</code> on interaction calls.
                    </p>
                  </div>
                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-1">
                    <p className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <QrCode className="w-4 h-4 text-[#6D28D9]" />
                      Railway &amp; WhatsApp Web
                    </p>
                    <p className="text-xs text-[#475569] leading-relaxed">
                      Railway hosts the web server and the persistent WhatsApp worker container (with volume storage for your linked WhatsApp Web session) which communicates with WhatsApp Web servers to deliver your alerts.
                    </p>
                  </div>
                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-1">
                    <p className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <Bell className="w-4 h-4 text-[#6D28D9]" />
                      Browser Push Providers
                    </p>
                    <p className="text-xs text-[#475569] leading-relaxed">
                      When you opt in to Web Push notifications, alert payloads are routed through your browser&apos;s push service (such as Google FCM, Apple Push, or Mozilla Autopush) using VAPID keys.
                    </p>
                  </div>
                </div>
              </div>

              {/* 07 */}
              <div id="disconnect-delete" className="p-6 sm:p-8 scroll-mt-24 space-y-4">
                <h2 className="text-xl font-bold text-[#0F172A]">07. Disconnecting Accounts &amp; Requesting Deletion</h2>

                <div className="space-y-3 text-sm text-[#334155] leading-relaxed">
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A] mb-1">Disconnecting Your Gmail Account</h3>
                    <p className="text-[#475569]">
                      Signing out or closing your browser session clears your in-memory Gmail access token immediately. You can also switch to a different Gmail account from <strong>Settings → Gmail Synchronization</strong>, or permanently revoke inBox2Whatsapp&apos;s read-only permission at any time in your Google Account under <strong>Security → Your connections to third-party apps &amp; services</strong>. Disconnecting or deleting data in inBox2Whatsapp never deletes or modifies emails inside your actual Gmail mailbox.
                    </p>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A] mb-1">Disconnecting or Logging Out Your WhatsApp Account</h3>
                    <p className="text-[#475569]">
                      In <strong>Settings → Personal WhatsApp Web (QR Code)</strong>, clicking <strong>Disconnect</strong> closes the worker browser session while keeping your saved session files for faster reconnection. Clicking <strong>Logout Device</strong> unlinks your WhatsApp Web device and permanently deletes your stored <code className="font-mono text-[12px]">LocalAuth</code> session directory, metadata file, and runtime cache from the Railway worker. You can also unlink the session directly from WhatsApp on your phone under <strong>Linked Devices</strong>.
                    </p>
                  </div>

                  <div className="p-4 rounded-lg bg-[#F8F7FC] space-y-2">
                    <h3 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
                      <Trash2 className="w-4 h-4 text-[#6D28D9]" />
                      How to Delete Your Account &amp; Personal Data
                    </h3>
                    <p className="text-xs sm:text-sm text-[#475569] leading-relaxed">
                      <strong>Self-Service Deletion:</strong> Inside <strong>Settings → Privacy &amp; Data Controls</strong>, click <strong>Delete Application Data</strong> to delete your saved user profile, settings, Gmail/WhatsApp connection metadata, synced email records, notification logs, in-app alerts, and push subscriptions from Firestore (up to 200 records per collection per run). Click <strong>Logout Device</strong> beforehand if you also have an active WhatsApp session on the worker.
                    </p>
                    <p className="text-xs sm:text-sm text-[#475569] leading-relaxed">
                      <strong>Full Account &amp; Deletion Requests:</strong> To request complete deletion of your Firebase Authentication login record, any remaining historical Firestore documents, and any persisted Railway worker session files, email{' '}
                      <a
                        href={`mailto:${SUPPORT_EMAIL}`}
                        className="font-semibold text-[#6D28D9] hover:underline break-all"
                      >
                        {SUPPORT_EMAIL}
                      </a>{' '}
                      from the email address associated with your account (or specify the registered email address) with the subject line <em>&ldquo;Account &amp; Data Deletion Request&rdquo;</em>.
                    </p>
                  </div>
                </div>
              </div>

              {/* 08 */}
              <div id="contact" className="p-6 sm:p-8 scroll-mt-24 space-y-3">
                <h2 className="text-xl font-bold text-[#0F172A]">08. Changes to This Policy &amp; Contact</h2>
                <p className="text-sm text-[#334155] leading-relaxed">
                  We may update this Privacy Policy when application features, connected integrations, or data practices change. When we do, we will update the <strong>Last Updated</strong> date at the top of this page.
                </p>
                <p className="text-sm text-[#334155] leading-relaxed">
                  If you have questions about this Privacy Policy, data handling, or deletion requests, please contact us at{' '}
                  <a
                    href={`mailto:${SUPPORT_EMAIL}`}
                    className="font-semibold text-[#6D28D9] hover:underline break-all"
                  >
                    {SUPPORT_EMAIL}
                  </a>
                  .
                </p>
              </div>
            </article>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E4E1EE] bg-white">
        <div className="max-w-6xl mx-auto px-6 py-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#64748B]">
          <span>
            inBox2Whatsapp — Privacy Policy · Support:{' '}
            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              className="font-medium text-[#6D28D9] hover:underline"
            >
              {SUPPORT_EMAIL}
            </a>
          </span>
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onBackToApp();
            }}
            className="font-medium text-[#6D28D9] hover:underline"
          >
            {isSignedIn ? 'Return to Application' : 'Return to Sign In'}
          </a>
        </div>
      </footer>
    </div>
  );
}
