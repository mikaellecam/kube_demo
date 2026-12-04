import { BDE_LOGO_PNG_BASE64 } from "@common/pdf/bde-logo";
import type { MailAttachment, MailMessage } from "@common/mail/mail.service";

/**
 * The mail the BDE's "name a président" bootstrap sends. It is the very first
 * thing the new président sees of the dashboard, and for most of them the only
 * instructions they will ever get, so it carries both logos and the three steps
 * that actually unblock the org.
 *
 * Both logos travel as inline attachments rather than URLs: mail clients block
 * remote images by default, which would have left the branding invisible in the
 * one message where it matters. The BDE logo is the same base64 asset the PDFs
 * use; the A&C one is the logo of their live fiche, which a brand new org does
 * not have yet, so the header degrades to the BDE logo alone.
 */

/** The org's own logo, read from the `ac-logos` bucket. */
export interface AcLogo {
  /** `<uuid>.<ext>` as stored, so nodemailer declares the right Content-Type. */
  filename: string;
  content: Buffer;
}

const BDE_LOGO_CID = "bde-logo";
const AC_LOGO_CID = "ac-logo";

/** `--primary` from the dashboard theme, hsl(0 73% 51%). */
const RED = "#dd2727";
const INK = "#18181b";
const MUTED = "#52525b";
const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";

const escapeHtml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * What is left to do, deliberately NOT itemised. A numbered to-do list in a
 * welcome mail reads as homework before the président has even signed in, and
 * the dashboard already prompts for each piece where it is needed.
 */
const REMAINING =
  "Il reste quelques informations à compléter, le dashboard te les indique au fil de l'eau.";

export function presidentWelcomeMail(params: {
  orgName: string;
  mandateYear: string;
  dashboardUrl: string;
  acLogo: AcLogo | null;
}): Omit<MailMessage, "to"> {
  const { orgName, mandateYear, dashboardUrl, acLogo } = params;
  const name = escapeHtml(orgName);
  const url = escapeHtml(dashboardUrl);

  const attachments: MailAttachment[] = [
    {
      filename: "bde-insa-hdf.png",
      content: Buffer.from(BDE_LOGO_PNG_BASE64, "base64"),
      cid: BDE_LOGO_CID,
    },
  ];
  if (acLogo) {
    attachments.push({ filename: acLogo.filename, content: acLogo.content, cid: AC_LOGO_CID });
  }

  const acLogoCell = acLogo
    ? `<td align="right" style="vertical-align:middle;">` +
      `<img src="cid:${AC_LOGO_CID}" alt="${name}" height="48" ` +
      `style="height:48px;max-height:48px;width:auto;display:block;margin-left:auto;border:0;"></td>`
    : "";

  const html =
    `<!doctype html><html lang="fr"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light only">` +
    `<title>${name}</title></head>` +
    `<body style="margin:0;padding:0;background:#f4f4f5;">` +
    // Preview line in the inbox list, hidden in the message itself.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">` +
    `Ton espace ${name} sur le dashboard du BDE est ouvert.</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ` +
    `style="background:#f4f4f5;"><tr><td align="center" style="padding:24px 12px;">` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" ` +
    `style="width:100%;max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;">` +
    // Header: BDE logo left, the org's own logo right when it has one.
    `<tr><td style="padding:28px 32px 24px 32px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td align="left" style="vertical-align:middle;">` +
    `<img src="cid:${BDE_LOGO_CID}" alt="BDE INSA Hauts-de-France" height="48" ` +
    `style="height:48px;max-height:48px;width:auto;display:block;border:0;"></td>` +
    acLogoCell +
    `</tr></table></td></tr>` +
    `<tr><td style="padding:0 32px;"><div style="height:3px;background:${RED};"></div></td></tr>` +
    `<tr><td style="padding:28px 32px 0 32px;font-family:${FONT};">` +
    `<h1 style="margin:0 0 16px 0;font-size:22px;line-height:30px;color:${INK};font-weight:700;">` +
    `Ton espace ${name} est ouvert</h1>` +
    `<p style="margin:0 0 16px 0;font-size:15px;line-height:23px;color:${INK};">Bonjour,</p>` +
    `<p style="margin:0 0 16px 0;font-size:15px;line-height:23px;color:${INK};">` +
    `Le BDE t'a désigné(e) président(e) de <strong>${name}</strong> sur son dashboard. ` +
    `C'est là que vous gérez votre fiche dans l'application, vos événements, vos actus, ` +
    `votre effectif et votre trésorerie.</p>` +
    `<p style="margin:0 0 24px 0;font-size:15px;line-height:23px;color:${INK};">` +
    `Connecte-toi avec ton compte de l'application BDE.</p>` +
    `</td></tr>` +
    // Bulletproof-ish button: colour on the cell, padding on the link. Centred
    // through the `align` attribute as well as the style, because Outlook's
    // Word renderer ignores `margin:auto` on a table.
    `<tr><td align="center" style="padding:0 32px 28px 32px;">` +
    `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" ` +
    `style="margin:0 auto;"><tr>` +
    `<td bgcolor="${RED}" style="border-radius:8px;">` +
    `<a href="${url}" style="display:inline-block;padding:13px 28px;font-family:${FONT};` +
    `font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">` +
    `Ouvrir le dashboard</a></td></tr></table></td></tr>` +
    `<tr><td style="padding:0 32px 8px 32px;font-family:${FONT};">` +
    `<div style="border-top:1px solid #e4e4e7;padding-top:24px;">` +
    `<p style="margin:0;font-size:15px;line-height:23px;color:${INK};">` +
    `Le mandat <strong>${escapeHtml(mandateYear)}</strong> est déjà ouvert à ton nom. ` +
    `${escapeHtml(REMAINING)}</p>` +
    `</div></td></tr>` +
    `<tr><td style="padding:20px 32px 32px 32px;font-family:${FONT};">` +
    `<p style="margin:0;font-size:15px;line-height:23px;color:${MUTED};">Le BDE INSA HdF</p>` +
    `</td></tr></table>` +
    `<p style="margin:16px 0 0 0;font-family:${FONT};font-size:12px;line-height:18px;` +
    `color:#71717a;max-width:600px;">` +
    `Tu reçois ce message parce que le BDE t'a désigné(e) président(e) de ${name}.</p>` +
    `</td></tr></table></body></html>`;

  const text =
    `Bonjour,\n\nLe BDE t'a désigné(e) président(e) de ${orgName} sur son dashboard. C'est là ` +
    `que vous gérez votre fiche dans l'application, vos événements, vos actus, votre effectif ` +
    `et votre trésorerie.\n\n` +
    `Connecte-toi avec ton compte de l'application BDE :\n` +
    `${dashboardUrl}\n\n` +
    `Le mandat ${mandateYear} est déjà ouvert à ton nom. ${REMAINING}\n\n` +
    `Le BDE INSA HdF`;

  return {
    subject: `${orgName} : ton espace sur le dashboard du BDE est ouvert`,
    text,
    html,
    attachments,
  };
}
