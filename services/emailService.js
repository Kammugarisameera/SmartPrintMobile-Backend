const nodemailer = require("nodemailer");
const HttpError = require("../utils/httpError");

// Sends password reset OTPs by email through any SMTP server (Gmail,
// Brevo, Zoho, Outlook...). The settings come only from .env. There is no
// pretend mode: without real settings nothing is sent and the app is told so.

const EMAIL_FAILED = "Unable to send the OTP email. Please try again.";
const APP_NAME = "SmartPrint";

const env = (name) => String(process.env[name] || "").trim();

const isEmailConfigured = () =>
  Boolean(env("SMTP_HOST") && env("SMTP_USER") && env("SMTP_PASS"));

// Rebuilt when the settings change, so tests and restarts pick them up
let cached = { key: "", transport: null };

function getTransport() {
  const port = Number(env("SMTP_PORT")) || 587;
  const settings = {
    host: env("SMTP_HOST"),
    port,
    // Port 465 starts encrypted. Others (587) switch to TLS with STARTTLS.
    secure: env("SMTP_SECURE")
      ? env("SMTP_SECURE").toLowerCase() === "true"
      : port === 465,
    // Refuse to send the password or the OTP without encryption, except to
    // a mail server on this computer
    requireTLS: !["localhost", "127.0.0.1"].includes(env("SMTP_HOST")),
    auth: { user: env("SMTP_USER"), pass: env("SMTP_PASS") },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  };
  const key = JSON.stringify(settings);

  if (cached.key !== key) {
    cached = { key, transport: nodemailer.createTransport(settings) };
  }

  return cached.transport;
}

// Printed when the backend starts. Names of settings only, never values.
function describeEmailSetup() {
  if (isEmailConfigured()) {
    return `Forgot Password email: on (${env("SMTP_HOST")})`;
  }

  return [
    "Forgot Password email: OFF. Set these in backend/.env:",
    "  SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_FROM"
  ].join("\n");
}

const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );

function buildResetEmail(otp, minutes) {
  const subject = `${otp} is your ${APP_NAME} password reset OTP`;

  const text = [
    `${APP_NAME} - Password Reset`,
    "",
    "Use this one-time password (OTP) to reset your SmartPrint password:",
    "",
    `    ${otp}`,
    "",
    `This OTP expires in ${minutes} minutes and can be used only once.`,
    "",
    "Security notice: SmartPrint staff will never ask for this OTP.",
    "Do not share it with anyone. If you did not ask to reset your",
    "password, ignore this email. Your password stays the same."
  ].join("\n");

  const html = `<!DOCTYPE html>
<html>
  <body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:#0B1F4B;padding:20px 24px;color:#ffffff;font-size:22px;font-weight:bold;">
                ${APP_NAME}
                <div style="font-size:13px;font-weight:normal;opacity:0.85;margin-top:4px;">Password reset</div>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;">
                <p style="margin:0 0 16px;font-size:15px;line-height:22px;">
                  Use this one-time password (OTP) to reset your ${APP_NAME} password:
                </p>
                <div style="text-align:center;margin:20px 0;">
                  <span style="display:inline-block;padding:14px 24px;border-radius:12px;background:#E8F0FE;border:1px solid #C9DAFB;font-size:32px;letter-spacing:8px;font-weight:bold;color:#1E5FD9;">${escapeHtml(otp)}</span>
                </div>
                <p style="margin:0 0 16px;font-size:14px;line-height:21px;color:#334155;">
                  This OTP expires in <strong>${minutes} minutes</strong> and can be used only once.
                </p>
                <div style="padding:12px 14px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;font-size:13px;line-height:20px;color:#991b1b;">
                  <strong>Security notice:</strong> ${APP_NAME} staff will never ask for this OTP.
                  Do not share it with anyone. If you did not ask to reset your password,
                  ignore this email. Your password stays the same.
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 24px;background:#f8fafc;font-size:12px;color:#64748b;">
                This is an automatic message from ${APP_NAME}. Please do not reply.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}

async function sendResetOtpEmail(to, otp, minutes) {
  if (!isEmailConfigured()) {
    throw new HttpError(503, "Email service is not set up");
  }

  try {
    await getTransport().sendMail({
      from: env("EMAIL_FROM") || `"${APP_NAME}" <${env("SMTP_USER")}>`,
      to,
      ...buildResetEmail(otp, minutes)
    });
  } catch (error) {
    // Only the error code: the address, the OTP and the password stay out
    // of the logs
    console.error(
      `Password reset email not sent. Code: ${error.code || error.responseCode || error.name}`
    );
    throw new HttpError(502, EMAIL_FAILED);
  }
}

module.exports = {
  EMAIL_FAILED,
  buildResetEmail,
  describeEmailSetup,
  isEmailConfigured,
  sendResetOtpEmail
};
