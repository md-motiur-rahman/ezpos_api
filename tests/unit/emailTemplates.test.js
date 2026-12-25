import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verificationEmail, emailChangeRequestedNotice } from '../../src/modules/auth/auth.emailTemplates.js';
import { paymentFailedWarningEmail } from '../../src/modules/billing/billing.emailTemplates.js';

test('verification email links the button and the fallback to the verify URL', () => {
  const url = 'https://example.com/verify-email?token=abc123';
  const { html } = verificationEmail(url);
  assert.equal(html.split(`href="${url}"`).length - 1, 2);
});

test('user-supplied text is escaped in emails', () => {
  const evil = '<a href="https://evil.test">Tom & Co</a>';
  const emails = [
    emailChangeRequestedNotice(evil),
    paymentFailedWarningEmail({
      companyName: evil,
      gracePeriodEndsAt: '2026-12-25T00:00:00Z',
      billingUrl: 'https://example.com/billing',
    }),
  ];
  for (const { html } of emails) {
    assert.ok(!html.includes(evil));
    assert.ok(html.includes('&lt;a href=&quot;https://evil.test&quot;&gt;Tom &amp; Co&lt;/a&gt;'));
  }
});
