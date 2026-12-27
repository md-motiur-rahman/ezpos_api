import { escapeHtml, renderEmail } from '../../utils/emailLayout.js';

/** Standard wording only: the admin's private reason must never reach the client. */
export function accessChangedEmail({ status, from, supportEmail }) {
  const contact = `Questions? Email <strong>${escapeHtml(supportEmail)}</strong>.`;

  if (status === 'suspended') {
    return {
      subject: 'Your EzPOS account has been suspended',
      html: renderEmail({
        heading: 'Your account has been suspended',
        paragraphs: [
          "You can't sign in to your EzPOS dashboard for now.",
          'Your shops can keep selling as normal, and your subscription payments continue.',
          'None of your data has been deleted.',
        ],
        footnote: contact,
      }),
    };
  }

  if (status === 'banned') {
    return {
      subject: 'Your EzPOS account has been banned',
      html: renderEmail({
        heading: 'Your account has been banned',
        paragraphs: [
          "You and your staff can't use EzPOS, including the till and kitchen screens.",
          'Your subscription payments are paused, so you will not be charged during this time.',
          'None of your data has been deleted.',
        ],
        footnote: contact,
      }),
    };
  }

  return {
    subject: 'Your EzPOS account is active again',
    html: renderEmail({
      heading: 'Your account is active again',
      paragraphs: [
        'You can sign in to your EzPOS dashboard again.',
        ...(from === 'banned'
          ? ['Your staff can use the till and kitchen screens, and your subscription payments have started again.']
          : []),
      ],
      footnote: contact,
    }),
  };
}
