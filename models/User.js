
const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      minlength: 3,
      maxlength: 30
    },

    // Optional. New accounts register without one; older accounts keep theirs.
    mobile: {
      type: String,
      trim: true,
      match: /^[6-9]\d{9}$/
    },

    // Required for new accounts, and the only way to reset a forgotten
    // password. Accounts made before email was added may not have one.
    email: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 254,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
    },

    passwordHash: {
      type: String,
      required: true,
      select: false
    },

    // Tokens issued before this time stop working
    passwordChangedAt: {
      type: Date,
      default: null
    },

    role: {
      type: String,
      enum: ["customer", "admin"],
      default: "customer"
    },

    isActive: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true,
    // Built by upgradeIndexes() when the backend starts, after the old
    // mobile index is removed. Built automatically, the new mobile index
    // would clash with the old one of the same name.
    autoIndex: false
  }
);

// One account per email and per mobile. Accounts without one are left out,
// so any number of accounts can have no mobile number.
for (const field of ["email", "mobile"]) {
  userSchema.index(
    { [field]: 1 },
    {
      unique: true,
      partialFilterExpression: { [field]: { $type: "string" } }
    }
  );
}

const User = mongoose.model("User", userSchema);

// Databases made before mobile became optional have a plain unique index
// on mobile, which allows only one account without a number. It is
// replaced by the partial one above. No user documents are changed.
User.upgradeIndexes = async () => {
  const indexes = await User.collection.indexes().catch(() => []);
  const old = indexes.find(
    (index) =>
      index.key?.mobile === 1 &&
      Object.keys(index.key).length === 1 &&
      index.unique &&
      !index.partialFilterExpression
  );

  if (old) {
    await User.collection.dropIndex(old.name);
    console.log("Users: mobile number index changed to allow no number");
  }

  await User.createIndexes();
};

module.exports = User;
