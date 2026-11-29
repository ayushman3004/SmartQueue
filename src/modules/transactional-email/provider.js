import { getMailTransporter } from '../email/email.service.js';

// Unknown outcomes are not retried automatically: the provider may have accepted the message.
export async function deliverEmail({ to, subject, text, attachment, key }) {
  const from = process.env.EMAIL_SUPPORT_FROM || '"ServeQ" <support@serveq.tech>';
  const replyTo = process.env.EMAIL_SUPPORT || 'support@serveq.tech';
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  if (apiKey) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST', signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ from, to: [to], reply_to: replyTo, subject, text,
          ...(attachment && { attachments: [{ filename: attachment.filename, content: attachment.content.toString('base64') }] }) }),
      });
      if (response.ok) return 'accepted';
      if (response.status === 429) return 'retry';
      return response.status >= 500 ? 'unknown' : 'failed';
    } catch { return 'unknown'; }
  }
  const transporter = getMailTransporter();
  if (!transporter) return 'retry';
  try {
    const receipt = await transporter.sendMail({ from, to, replyTo, subject, text,
      ...(attachment && { attachments: [{ filename: attachment.filename, content: attachment.content, contentType: 'application/pdf' }] }) });
    return receipt.accepted?.length ? 'accepted' : 'failed';
  } catch { return 'unknown'; }
}
