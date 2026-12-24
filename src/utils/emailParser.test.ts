import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSenderHeader,
  htmlToPlainText,
  analyzeSpamMetadata,
  mergeUniqueMessageIds,
  redactSensitiveSnippets,
} from './emailParser';

test('parseSenderHeader extracts name and normalized email', () => {
  const result = parseSenderHeader('"Talent Team" <Careers@Example.COM>');
  assert.equal(result.name, 'Talent Team');
  assert.equal(result.email, 'careers@example.com');
});

test('parseSenderHeader handles bare email addresses', () => {
  const result = parseSenderHeader('alerts@university.edu');
  assert.equal(result.name, 'alerts');
  assert.equal(result.email, 'alerts@university.edu');
});

test('htmlToPlainText strips scripts, styles, and tags safely', () => {
  const html = '<div><style>.a{color:red}</style><script>alert(1)</script><p>Hello &amp; welcome<br/>Interview tomorrow.</p></div>';
  const text = htmlToPlainText(html);
  assert.equal(text.includes('alert(1)'), false);
  assert.equal(text.includes('color:red'), false);
  assert.equal(text.includes('Hello & welcome'), true);
  assert.equal(text.includes('Interview tomorrow.'), true);
});

test('analyzeSpamMetadata flags mismatched display brand, misleading links, and risky attachments', () => {
  const result = analyzeSpamMetadata({
    sender: 'PayPal Security',
    senderEmail: 'support@verify-random-123.xyz',
    subject: 'Urgent: verify your account password now',
    bodyText: 'Please confirm your password immediately at http://198.51.100.7/login',
    rawHtml: '<a href="https://evil-phish.top/grab">https://paypal.com/security</a>',
    attachments: [
      {
        filename: 'invoice.pdf.exe',
        mimeType: 'application/octet-stream',
        size: 4096,
        risky: true,
        riskReason: 'Misleading double file extension',
      },
    ],
  });
  assert.equal(result.score >= 80, true);
  assert.equal(result.signals.length >= 4, true);
});

test('analyzeSpamMetadata does not flag legitimate promotional or academic emails as spam', () => {
  const result = analyzeSpamMetadata({
    sender: 'University Placement Cell',
    senderEmail: 'placements@vit.edu',
    subject: 'Summer Internship Drive Registration Deadline',
    bodyText: 'Register on the campus portal before Friday 5 PM. Special newsletter updates included.',
    rawHtml: '',
    attachments: [
      {
        filename: 'schedule.pdf',
        mimeType: 'application/pdf',
        size: 102400,
        risky: false,
      },
    ],
  });
  assert.equal(result.score, 0);
  assert.equal(result.signals.length, 0);
});

test('mergeUniqueMessageIds prevents duplicate processing', () => {
  const fresh = mergeUniqueMessageIds(['a', 'b'], ['b', 'c', 'c', 'd']);
  assert.deepEqual(fresh, ['c', 'd']);
});

test('redactSensitiveSnippets masks card numbers and OTP codes', () => {
  const redacted = redactSensitiveSnippets('Your OTP: 482910 and card 4111-1111-1111-1234');
  assert.equal(redacted.includes('482910'), false);
  assert.equal(redacted.includes('4111-1111-1111-1234'), false);
});
