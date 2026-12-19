const Setting = require("../models/Setting");

const fromEnv = (name, fallback) => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) ? value : fallback;
};

const getDefaults = () => ({
  shopName: "SmartPrint",
  address: "",
  phone: "",
  openingHours: "",
  bwPrice: fromEnv("XEROX_BW_PRICE", 2),
  colorPrice: fromEnv("XEROX_COLOR_PRICE", 10),
  a3Multiplier: fromEnv("XEROX_A3_MULTIPLIER", 2),
  spiralBindingPrice: fromEnv("SPIRAL_BINDING_PRICE", 30),
  normalBindingPrice: fromEnv("NORMAL_BINDING_PRICE", 20),
  urgentCharge: fromEnv("FAST_XEROX_CHARGE", 10)
});

const FIELDS = Object.keys(getDefaults());

async function getSettings() {
  const settings = getDefaults();
  const saved = await Setting.findOne({ key: "shop" }).lean();

  if (saved) {
    for (const field of FIELDS) {
      if (saved[field] !== undefined) settings[field] = saved[field];
    }
  }

  return settings;
}

async function saveSettings(changes) {
  const setting =
    (await Setting.findOne({ key: "shop" })) ||
    new Setting({ key: "shop", ...getDefaults() });

  for (const field of FIELDS) {
    if (changes[field] !== undefined) setting[field] = changes[field];
  }

  await setting.save();

  return getSettings();
}

module.exports = { getSettings, saveSettings };