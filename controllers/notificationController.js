const Notification = require("../models/Notification");
const PushToken = require("../models/PushToken");
const HttpError = require("../utils/httpError");

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[\w-]{1,100}\]$/;

function readToken(req) {
  const token = req.body?.token;

  if (typeof token !== "string" || !EXPO_TOKEN.test(token)) {
    throw new HttpError(400, "Invalid push token");
  }

  return token;
}

const countUnread = (user) =>
  Notification.countDocuments({ user: user._id, readAt: null });

// The customer's own updates, newest first
exports.getNotifications = async (req, res) => {
  const [notifications, unreadCount] = await Promise.all([
    Notification.find({ user: req.user._id })
      .select("order type title body readAt createdAt")
      .sort({ createdAt: -1, _id: -1 })
      .limit(100)
      .lean(),
    countUnread(req.user)
  ]);

  res.json({ notifications, unreadCount });
};

exports.markRead = async (req, res) => {
  const filter = { _id: String(req.params.id), user: req.user._id };

  if (!(await Notification.exists(filter))) {
    throw new HttpError(404, "Notification not found");
  }

  await Notification.updateOne(
    { ...filter, readAt: null },
    { readAt: new Date() }
  );

  res.json({ unreadCount: await countUnread(req.user) });
};

exports.markAllRead = async (req, res) => {
  await Notification.updateMany(
    { user: req.user._id, readAt: null },
    { readAt: new Date() }
  );

  res.json({ unreadCount: await countUnread(req.user) });
};

// Called after every login. The phone then belongs to this customer only.
exports.savePushToken = async (req, res) => {
  const token = readToken(req);
  const platform = String(req.body.platform || "");

  if (!["android", "ios"].includes(platform)) {
    throw new HttpError(400, "Invalid platform");
  }

  await PushToken.updateOne(
    { token },
    { $set: { user: req.user._id, platform } },
    { upsert: true }
  );

  res.json({ message: "Notifications are on" });
};

// Called at logout, and when an admin logs in on a customer's phone
exports.removePushToken = async (req, res) => {
  await PushToken.deleteOne({ token: readToken(req) });

  res.json({ message: "Notifications are off" });
};
