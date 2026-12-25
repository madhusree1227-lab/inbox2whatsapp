import { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          compact
            ? 'w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#EDE9FE] text-[#5B21B6] text-xs font-semibold hover:bg-[#DDD6FE] transition-colors whitespace-nowrap'
            : 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#DDD6FE] bg-[#F5F3FF] text-[#5B21B6] text-xs font-medium hover:bg-[#EDE9FE] transition-colors whitespace-nowrap'
        }
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        Install App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={
            compact
              ? 'w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-[#E4E1EE] text-[#334155] text-xs font-medium hover:bg-[#F3F0FA] transition-colors whitespace-nowrap'
              : 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#E4E1EE] text-[#334155] text-xs font-medium hover:bg-[#F3F0FA] transition-colors whitespace-nowrap'
          }
        >
          <Smartphone className="w-3.5 h-3.5 text-[#6D28D9] shrink-0" />
          Install on iPhone
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/45 p-4">
            <div className="w-full max-w-sm rounded-xl bg-white border border-[#E4E1EE] p-5 shadow-xl space-y-3">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-base font-bold text-[#0F172A]">Install on iPhone / iPad</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install instructions"
                  className="p-1 rounded hover:bg-[#F3F0FA] text-[#64748B]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-[#475569] leading-relaxed">
                iOS requires installing this web app to your Home Screen before Web Push notifications can be enabled:
              </p>
              <ol className="list-decimal pl-5 text-xs text-[#334155] space-y-1.5 leading-relaxed">
                <li>Tap the <strong>Share</strong> button in Safari&apos;s toolbar.</li>
                <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                <li>Open <strong>inBox2WA</strong> from your Home Screen and tap <strong>Enable Notifications</strong> in Settings.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full py-2 rounded-lg bg-[#6D28D9] text-white text-xs font-medium hover:bg-[#5B21B6] transition-colors"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
