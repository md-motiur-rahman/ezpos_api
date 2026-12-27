import config from '../config/index.js';

/** Escape user-supplied text (company name, email address) before it goes into email HTML. */
export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;";

/**
 * The one shared look for every EzPOS email. Tables and inline styles are
 * deliberate: Outlook and Gmail ignore most modern CSS.
 *
 * `heading`, `paragraphs` and `footnote` are inserted as HTML, so callers must
 * pass any user-supplied text through escapeHtml() first.
 */
export function renderEmail({ heading, paragraphs, button, footnote }) {
  const body = paragraphs
    .map((p) => `<p style="margin:0 0 16px;${FONT}font-size:16px;line-height:24px;color:#404040;">${p}</p>`)
    .join('\n');

  const url = button && escapeHtml(button.url);
  const buttonHtml = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
  <tr><td bgcolor="#171717" style="border-radius:8px;">
    <a href="${url}" style="display:inline-block;padding:14px 28px;${FONT}font-size:16px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;">${button.label}</a>
  </td></tr>
</table>
<p style="margin:0 0 16px;${FONT}font-size:13px;line-height:20px;color:#737373;">Button not working? Copy this link into your browser:<br>
<a href="${url}" style="color:#525252;word-break:break-all;">${url}</a></p>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
</head>
<body style="margin:0;padding:0;background-color:#f5f5f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f5f5f5">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td style="padding:0 0 20px;${FONT}font-size:22px;line-height:28px;font-weight:700;color:#171717;"><img src="${escapeHtml(config.env.frontendUrl)}/logo-email.png" width="158" height="44" alt="EzPOS" style="display:block;border:0;"></td></tr>
<tr><td bgcolor="#ffffff" style="padding:32px;border:1px solid #e5e5e5;border-radius:12px;">
<h1 style="margin:0 0 16px;${FONT}font-size:24px;line-height:32px;font-weight:700;color:#171717;">${heading}</h1>
${body}
${buttonHtml}
<p style="margin:8px 0 0;padding:16px 0 0;border-top:1px solid #e5e5e5;${FONT}font-size:13px;line-height:20px;color:#737373;">${footnote}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
