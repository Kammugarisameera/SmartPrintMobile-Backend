const PushToken = require("../models/PushToken");

// Sends phone notifications through Expo's push service

const API = "https://exp.host/--/api/v2/push";
const RECEIPT_DELAY = 15 * 60 * 1000;

async function callExpo(path, body) {
  const response = await fetch(`${API}/${path}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      // Only needed when "enhanced push security" is on in the Expo account
      ...(process.env.EXPO_ACCESS_TOKEN
        ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` }
        : {})
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });
  const result = await response.json().catch(() => ({}));

  if (!response.ok || !result.data) {
    throw new Error(result.errors?.[0]?.code || `HTTP ${response.status}`);
  }

  return result.data;
}

// The app was removed from the phone, or Expo reported another problem
async function handleError(token, result) {
  const reason = result.details?.error || "unknown";

  if (reason === "DeviceNotRegistered") {
    await PushToken.deleteOne({ token });
  } else {
    console.error(`Push notification failed: ${reason}`);
  }
}

// Expo reports delivery problems, such as missing Firebase keys, later
async function checkReceipts(tokenByTicket) {
  const receipts = await callExpo("getReceipts", {
    ids: [...tokenByTicket.keys()]
  });

  for (const [id, receipt] of Object.entries(receipts)) {
    if (receipt.status === "error" && tokenByTicket.has(id)) {
      await handleError(tokenByTicket.get(id), receipt);
    }
  }
}

async function sendPush(userId, { title, body, data }) {
  const devices = await PushToken.find({ user: userId })
    .sort({ updatedAt: -1 })
    .limit(20)
    .lean();

  if (devices.length === 0) return;

  const tickets = await callExpo(
    "send",
    devices.map(({ token }) => ({
      to: token,
      title,
      body,
      data,
      sound: "default",
      priority: "high",
      // Created by the app (src/services/push.ts)
      channelId: "orders"
    }))
  );
  const tokenByTicket = new Map();

  for (const [index, ticket] of tickets.entries()) {
    const { token } = devices[index];

    if (ticket.status === "ok") tokenByTicket.set(ticket.id, token);
    else await handleError(token, ticket);
  }

  if (tokenByTicket.size > 0) {
    setTimeout(() => {
      checkReceipts(tokenByTicket).catch((error) =>
        console.error("Push receipts not available:", error.message)
      );
    }, RECEIPT_DELAY).unref();
  }
}

module.exports = { sendPush };
