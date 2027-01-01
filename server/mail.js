// ============================================================================
//  Испраќање е-пошта преку SMTP (nodemailer) — заедничко за api/apply.js (барања до давателите)
//  и api/partner.js (известување до сопственикот дека давател внел услови).
//  Поставки: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS (види .env.example и MAIL_SERVICE во
//  src/requests.js). Содржината на пораките не се запишува во лог.
// ============================================================================
import nodemailer from 'nodemailer';

export const smtpConfigured = (env = process.env) => Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.MAIL_FROM);

let transport = null;
export function defaultSendMail(message) {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      // Без запис на содржината: nodemailer не печати ништо ако `logger` не е вклучен.
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    });
  }
  return transport.sendMail(message);
}
