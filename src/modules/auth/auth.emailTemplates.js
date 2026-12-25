import { escapeHtml, renderEmail } from '../../utils/emailLayout.js';

export function verificationEmail(verifyUrl) {
  return {
    subject: 'Verify your email address',
    html: renderEmail({
      heading: 'Welcome to EzPOS',
      paragraphs: ['Please confirm your email address to activate your account.'],
      button: { label: 'Verify my email', url: verifyUrl },
      footnote:
        "This link expires in 24 hours. If you didn't create this account, you can ignore this email.",
    }),
  };
}

export function passwordResetEmail(resetUrl) {
  return {
    subject: 'Reset your password',
    html: renderEmail({
      heading: 'Reset your password',
      paragraphs: ['We received a request to reset your password.'],
      button: { label: 'Reset my password', url: resetUrl },
      footnote:
        "This link expires in 1 hour. If you didn't request this, you can ignore this email - your password won't change.",
    }),
  };
}

export function emailChangeConfirmation(confirmUrl) {
  return {
    subject: 'Confirm your new email address',
    html: renderEmail({
      heading: 'Confirm your new email',
      paragraphs: ['Please confirm this is your new email address.'],
      button: { label: 'Confirm new email', url: confirmUrl },
      footnote:
        "This link expires in 24 hours. If you didn't request this, you can ignore this email.",
    }),
  };
}

export function emailChangeRequestedNotice(newEmail) {
  return {
    subject: 'Email change requested on your account',
    html: renderEmail({
      heading: 'Email change requested',
      paragraphs: [
        `A request was made to change your account email to <strong>${escapeHtml(newEmail)}</strong>.`,
        'If this was you, no action is needed - the change takes effect once the new address is confirmed.',
      ],
      footnote:
        "<strong>If this wasn't you</strong>, please change your password immediately and contact support.",
    }),
  };
}
