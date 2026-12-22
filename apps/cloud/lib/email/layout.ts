interface EmailLayout {
  preheader: string;
  heading: string;
  context?: string;
  body: string;
  action?: { label: string; href: string };
  detail?: string;
  styles?: string;
}

export function escapeEmailHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  })[character]!);
}

// Strings passed to the layout are trusted markup. Escape app-supplied values
// at the call site. Supabase escapes its variables when it renders the result.
export function renderEmail({ preheader, heading, context = '', body, action, detail, styles = '' }: EmailLayout): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    @media only screen and (max-width: 480px) {
      .email-outer { padding: 16px 12px !important; }
      .email-header, .email-content { padding-left: 22px !important; padding-right: 22px !important; }
      .email-title { font-size: 28px !important; line-height: 34px !important; }
    }
    @media (prefers-color-scheme: dark) {
      .email-bg { background-color: #181715 !important; }
      .email-content { background-color: #24221f !important; border-color: #403a35 !important; }
      .email-title { color: #fffaf5 !important; }
      .email-copy { color: #e5ddd5 !important; }
      .email-detail { color: #c1b7ae !important; border-color: #51483f !important; }
      .email-detail a { color: #ffab73 !important; }
      .email-code { color: #fffaf5 !important; background-color: #3c2d22 !important; }
    }
${styles}  </style>
</head>
<body class="email-bg" style="margin:0;padding:0;background-color:#f5f3ef;font-family:Arial,Helvetica,sans-serif">
  <div style="display:none;visibility:hidden;opacity:0;font-size:1px;line-height:1px;max-height:0;max-width:0;overflow:hidden;mso-hide:all">${preheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f5f3ef" class="email-bg">
    <tr><td align="center" class="email-outer" style="padding:40px 16px">
      <!--[if mso]><table role="presentation" width="560" align="center" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:560px;border-collapse:separate">
        <tr><td bgcolor="#25221f" class="email-header" style="padding:18px 32px;border-radius:12px 12px 0 0;color:#fffaf5;font-size:24px;line-height:28px;font-weight:800;letter-spacing:-0.035em">
          adport<span aria-hidden="true" style="color:#ff6b00;font-size:1.3em;line-height:0">.</span>
        </td></tr>
        <tr><td bgcolor="#ffffff" class="email-content" style="padding:32px;border:1px solid #e6e0d9;border-top:0;border-radius:0 0 12px 12px;text-align:left">
          ${context}<h1 class="email-title" style="margin:0 0 14px;color:#292925;font-size:32px;line-height:38px;font-weight:700;letter-spacing:-0.8px;overflow-wrap:anywhere">${heading}</h1>
          <div class="email-copy" style="color:#424245;font-size:16px;line-height:26px;overflow-wrap:anywhere">${body}</div>
${action ? `          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:24px">
            <tr><td bgcolor="#ff6b00" style="border-radius:7px;mso-padding-alt:12px 22px">
              <a href="${action.href}" style="display:inline-block;border-radius:7px;padding:12px 22px;background-color:#ff6b00;color:#211a15;font-size:15px;font-weight:700;line-height:20px;text-decoration:none;mso-padding-alt:0">${action.label}</a>
            </td></tr>
          </table>
` : ''}${detail ? `          <p class="email-detail" style="margin:26px 0 0;padding-top:16px;border-top:1px solid #e6e0d9;color:#5e5e63;font-size:13px;line-height:21px;overflow-wrap:anywhere">${detail}</p>
` : ''}        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>
`;
}
