export interface CompanyEmailAlertInput {
  toEmail: string;
  companyName: string;
  departmentName: string;
  priority: string;
  sender: string;
  subject: string;
  preview: string;
  appUrl?: string;
}

export interface CompanyEmailSendResult {
  status: 'sent' | 'failed' | 'unconfigured';
  error?: string;
  providerMessageId?: string;
}

export function isCompanyEmailNotifierConfigured(): boolean {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.COMPANY_EMAIL_FROM || '').trim();
  return Boolean(apiKey && fromEmail);
}

export async function sendCompanyEmailAlert(
  input: CompanyEmailAlertInput
): Promise<CompanyEmailSendResult> {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.COMPANY_EMAIL_FROM || '').trim();
  if (!apiKey || !fromEmail) {
    return {
      status: 'unconfigured',
      error: 'Email notifications are not configured. Set RESEND_API_KEY and COMPANY_EMAIL_FROM on the server.',
    };
  }

  const toEmail = String(input.toEmail || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(toEmail)) {
    return { status: 'failed', error: 'Invalid recipient email address.' };
  }

  const appLink = (input.appUrl || process.env.APP_URL || '').trim();
  const textBody = [
    `[${input.companyName}] ${input.priority} Email Alert — ${input.departmentName}`,
    '',
    `From: ${input.sender}`,
    `Subject: ${input.subject}`,
    '',
    input.preview ? `Summary: ${input.preview}` : '',
    '',
    'Action required: Open inBox2Whatsapp Company Edition and click Acknowledge to confirm receipt.',
    appLink ? `Dashboard: ${appLink}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        subject: `[${input.priority}] ${input.departmentName}: ${input.subject}`.slice(0, 140),
        text: textBody.slice(0, 4000),
      }),
      signal: AbortSignal.timeout(12000),
    });

    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) {
      return {
        status: 'failed',
        error: String(data.message || `Email provider returned HTTP ${res.status}.`).slice(0, 220),
      };
    }

    return {
      status: 'sent',
      providerMessageId: data.id || undefined,
    };
  } catch (err) {
    return {
      status: 'failed',
      error: err instanceof Error ? err.message.slice(0, 220) : 'Failed to send email alert.',
    };
  }
}
