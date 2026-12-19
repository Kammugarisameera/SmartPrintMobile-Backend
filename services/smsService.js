const HttpError = require("../utils/httpError");

// Sends login OTPs by SMS. The provider is chosen with OTP_PROVIDER in .env.
// There is no pretend provider: without real credentials nothing is sent and
// the app is told so.

const TIMEOUT = 10000;
const SMS_FAILED = "Unable to send the OTP. Please try again.";

async function post(url, headers, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT)
  });

  return { response, data: await response.json().catch(() => ({})) };
}

const PROVIDERS = {
  fast2sms: {
    // Either the OTP API (FAST2SMS_OTP_ID) or the DLT route
    isConfigured: (env) =>
      Boolean(
        env.FAST2SMS_API_KEY &&
          (env.FAST2SMS_OTP_ID ||
            (env.FAST2SMS_SENDER_ID && env.FAST2SMS_MESSAGE_ID))
      ),

    async send(env, mobile, otp, minutes) {
      const headers = { Authorization: env.FAST2SMS_API_KEY };
      const { response, data } = env.FAST2SMS_OTP_ID
        ? await post("https://www.fast2sms.com/dev/otp/send", headers, {
            mobile,
            otp_id: env.FAST2SMS_OTP_ID,
            otp,
            otp_length: otp.length,
            otp_expiry: minutes
          })
        : await post("https://www.fast2sms.com/dev/bulkV2", headers, {
            route: "dlt",
            sender_id: env.FAST2SMS_SENDER_ID,
            message: env.FAST2SMS_MESSAGE_ID,
            variables_values: otp,
            numbers: mobile
          });

      return {
        sent: response.ok && data.return === true,
        code: data.status_code || response.status
      };
    }
  },

  msg91: {
    isConfigured: (env) =>
      Boolean(env.MSG91_AUTH_KEY && env.MSG91_TEMPLATE_ID),

    async send(env, mobile, otp) {
      const { response, data } = await post(
        "https://control.msg91.com/api/v5/flow",
        { authkey: env.MSG91_AUTH_KEY },
        {
          template_id: env.MSG91_TEMPLATE_ID,
          short_url: "0",
          recipients: [
            {
              mobiles: `91${mobile}`,
              [env.MSG91_OTP_VARIABLE || "OTP"]: otp
            }
          ]
        }
      );

      // MSG91 also answers 200 for errors such as a wrong key
      return {
        sent: response.ok && data.type === "success",
        code: data.code || response.status
      };
    }
  }
};

function getProvider() {
  const name = String(process.env.OTP_PROVIDER || "").trim().toLowerCase();
  const provider = Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : null;

  return provider?.isConfigured(process.env) ? { name, ...provider } : null;
}

const isSmsConfigured = () => getProvider() !== null;

// Printed when the server starts. Names of settings only, never values.
function describeSmsSetup() {
  if (isSmsConfigured()) {
    return `Forgot Password SMS: on (${process.env.OTP_PROVIDER})`;
  }

  return [
    "Forgot Password SMS: OFF. Set one of these in backend/.env:",
    "  OTP_PROVIDER=fast2sms, FAST2SMS_API_KEY, FAST2SMS_OTP_ID",
    "  OTP_PROVIDER=fast2sms, FAST2SMS_API_KEY, FAST2SMS_SENDER_ID, FAST2SMS_MESSAGE_ID",
    "  OTP_PROVIDER=msg91, MSG91_AUTH_KEY, MSG91_TEMPLATE_ID"
  ].join("\n");
}

async function sendOtpSms(mobile, otp, minutes) {
  const provider = getProvider();

  if (!provider) {
    throw new HttpError(503, "SMS service is not set up");
  }

  let result;

  try {
    result = await provider.send(process.env, mobile, otp, minutes);
  } catch (error) {
    result = { sent: false, code: error.name };
  }

  if (!result.sent) {
    // Only the code: the number, the OTP and the key must stay out of logs
    console.error(`SMS not sent by ${provider.name}. Code: ${result.code}`);
    throw new HttpError(502, SMS_FAILED);
  }
}

module.exports = {
  SMS_FAILED,
  describeSmsSetup,
  isSmsConfigured,
  sendOtpSms
};
