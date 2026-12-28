import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateAlertRules,
  normalizeKeywordRule,
  normalizeMutedDomainRule,
  normalizeVipSenderRule,
  sanitizeAlertRules,
} from './alertRules';

test('normalizers validate emails, domains, and keywords cleanly', () => {
  assert.equal(normalizeVipSenderRule('Alice <CEO@Acme.com>'), 'ceo@acme.com');
  assert.equal(normalizeVipSenderRule('@Client.org'), '@client.org');
  assert.equal(normalizeVipSenderRule('partner.io'), '@partner.io');
  assert.equal(normalizeVipSenderRule('not valid email'), null);

  assert.equal(normalizeMutedDomainRule('https://mail.NewsLetter.com/unsub'), 'mail.newsletter.com');
  assert.equal(normalizeMutedDomainRule('@Promo.Example.org'), 'promo.example.org');
  assert.equal(normalizeMutedDomainRule('localhost'), null);

  assert.equal(normalizeKeywordRule('  wire   transfer '), 'wire transfer');
  assert.equal(normalizeKeywordRule('x'), null);
});

test('sanitizeAlertRules deduplicates case-insensitively and enforces 25-item cap', () => {
  const dirty = Array.from({ length: 30 }, (_, i) => `vip${i}@example.com`);
  const clean = sanitizeAlertRules({
    vipSenders: ['Boss@Co.com', 'boss@co.com', ...dirty],
    mutedDomains: ['News.com', '@news.com'],
    priorityKeywords: ['Invoice', 'invoice', 'a'],
    muteKeywords: ['Unsubscribe', 'unsubscribe'],
  });
  assert.equal(clean.vipSenders.length, 25);
  assert.equal(clean.mutedDomains.length, 1);
  assert.deepEqual(clean.priorityKeywords, ['Invoice']);
  assert.deepEqual(clean.muteKeywords, ['Unsubscribe']);
});

test('evaluateAlertRules enforces precedence: spam -> mute -> VIP/priority -> neutral', () => {
  const rules = {
    vipSenders: ['vip@client.com', '@exec.org'],
    mutedDomains: ['client.com', 'newsletter.io'],
    priorityKeywords: ['wire transfer', 'urgent deadline'],
    muteKeywords: ['weekly digest'],
  };

  // 1. Spam cannot be unblocked by VIP sender or priority keyword
  const spamVip = evaluateAlertRules(
    {
      sender: 'VIP',
      senderEmail: 'vip@exec.org',
      subject: 'Urgent deadline invoice',
      bodyPreview: '',
      aiSummary: '',
      classification: 'SPAM',
      isSpam: true,
    },
    rules
  );
  assert.equal(spamVip.outcome, 'spam_blocked');

  // 2. Muted domain suppresses even if sender is also VIP
  const mutedDomain = evaluateAlertRules(
    {
      sender: 'VIP',
      senderEmail: 'vip@client.com',
      subject: 'Wire transfer',
      bodyPreview: '',
      aiSummary: '',
      classification: 'IMPORTANT',
      isSpam: false,
    },
    rules
  );
  assert.equal(mutedDomain.outcome, 'muted');
  assert.equal(mutedDomain.matchedRuleType, 'muted_domain');

  // 3. Mute keyword suppresses subdomain newsletter
  const mutedKw = evaluateAlertRules(
    {
      sender: 'Digest',
      senderEmail: 'updates@mail.exec.org',
      subject: 'Weekly Digest: Urgent Deadline',
      bodyPreview: '',
      aiSummary: '',
      classification: 'NORMAL',
      isSpam: false,
    },
    rules
  );
  assert.equal(mutedKw.outcome, 'muted');
  assert.equal(mutedKw.matchedRuleType, 'mute_keyword');

  // 4. VIP domain boosts NORMAL email
  const vipBoost = evaluateAlertRules(
    {
      sender: 'Founder',
      senderEmail: 'founder@board.exec.org',
      subject: 'Quick note',
      bodyPreview: '',
      aiSummary: '',
      classification: 'NORMAL',
      isSpam: false,
    },
    rules
  );
  assert.equal(vipBoost.outcome, 'boosted');
  assert.equal(vipBoost.matchedRuleType, 'vip_sender');

  // 5. Priority keyword boosts PROMOTIONS/NORMAL email
  const kwBoost = evaluateAlertRules(
    {
      sender: 'Accounts',
      senderEmail: 'billing@vendor.com',
      subject: 'Updated wire transfer instructions',
      bodyPreview: '',
      aiSummary: '',
      classification: 'NORMAL',
      isSpam: false,
    },
    rules
  );
  assert.equal(kwBoost.outcome, 'boosted');
  assert.equal(kwBoost.matchedRuleType, 'priority_keyword');
});
