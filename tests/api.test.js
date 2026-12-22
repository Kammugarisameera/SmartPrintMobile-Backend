// Runs against a temporary in-memory MongoDB. It never uses the database
// in .env. Only Razorpay, SMTP and Expo calls are replaced.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { startTestDatabase } = require("./testDatabase");
const mongoose = require("mongoose");
const { PDFDocument } = require("pdf-lib");

Object.assign(process.env, {
  MONGODB_URI: "mongodb://unused",
  JWT_SECRET: "test-secret",
  JWT_EXPIRES_IN: "1h",
  ADMIN_SETUP_KEY: "setup",
  RAZORPAY_KEY_ID: "rzp_test_unit",
  RAZORPAY_KEY_SECRET: "razorpay-secret",
  RAZORPAY_WEBHOOK_SECRET: "webhook-secret",
  XEROX_BW_PRICE: "2",
  XEROX_COLOR_PRICE: "10",
  FAST_XEROX_CHARGE: "20",
  CLIENT_ORIGIN: ""
});

// Razorpay order ID -> payments that Razorpay would report
const attempts = new Map();
let created = 0;

// Emails that the SMTP server would have received
const mailbox = { sent: [], works: true, settings: [] };

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "nodemailer") {
    return {
      createTransport: (settings) => {
        mailbox.settings.push(settings);

        return {
          sendMail: async (message) => {
            if (!mailbox.works) {
              throw Object.assign(new Error("Invalid login"), {
                code: "EAUTH"
              });
            }
            mailbox.sent.push(message);
            return { messageId: `m${mailbox.sent.length}` };
          }
        };
      }
    };
  }

  if (request !== "razorpay") return load.call(this, request, ...rest);

  return class {
    orders = {
      create: async () => ({ id: `order_${++created}` }),
      fetchPayments: async (id) => ({ items: attempts.get(id) || [] })
    };
  };
};

const app = require("../server");
const Product = require("../models/Product");
const Order = require("../models/Order");

let database;
let server;
let base;
const files = [];

async function api(method, url, { token, body, form, raw, headers } = {}) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: form || raw || (body ? JSON.stringify(body) : undefined)
  });
  const text = await response.text();
  let data = text;

  try {
    data = JSON.parse(text);
  } catch {
    // Not JSON
  }

  return { status: response.status, data, headers: response.headers };
}

const sign = (text, secret) =>
  crypto.createHmac("sha256", secret).update(text).digest("hex");

// The mobile number is optional; older tests still give one
const register = async (username, mobile) =>
  (
    await api("POST", "/api/auth/register", {
      body: {
        username,
        email: `${username.toLowerCase()}@test.example`,
        ...(mobile ? { mobile } : {}),
        password: "password1"
      }
    })
  ).data.token;

async function uploadPdf(token, pages, name = "notes.pdf") {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) pdf.addPage();

  const form = new FormData();
  form.append(
    "document",
    new Blob([await pdf.save()], { type: "application/pdf" }),
    name
  );

  const result = await api("POST", "/api/orders/upload", { token, form });
  if (result.data.fileUrl) files.push(result.data.fileUrl);
  return result;
}

async function pay(token, orderId) {
  const session = await api("POST", `/api/orders/${orderId}/create-payment`, {
    token
  });
  const id = session.data.paymentOrder.id;

  return api("POST", `/api/orders/${orderId}/verify-payment`, {
    token,
    body: {
      razorpay_order_id: id,
      razorpay_payment_id: `pay_${id}`,
      razorpay_signature: sign(`${id}|pay_${id}`, "razorpay-secret")
    }
  });
}

let admin;
let customer;
let other;
let pen;

before(async () => {
  database = await startTestDatabase();
  await mongoose.connect(database.uri);
  // As the backend does when it starts
  await require("../models/User").upgradeIndexes();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;

  await api("POST", "/api/admin/setup", {
    body: {
      username: "owner",
      mobile: "9000000001",
      password: "password1",
      setupKey: "setup"
    }
  });
  admin = (
    await api("POST", "/api/auth/login", {
      body: { username: "owner", password: "password1" }
    })
  ).data.token;
  customer = await register("Asha", "9000000002");
  other = await register("ravi", "9000000003");
  pen = (
    await api("POST", "/api/products", {
      token: admin,
      body: { name: "Pen", price: 10.5, stock: 10, category: "Pens" }
    })
  ).data.product;
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await database.stop();

  for (const file of files) {
    fs.rmSync(path.join(__dirname, "..", file), { force: true });
  }
});

test("registration and login validation", async () => {
  const email = "newuser@test.example";
  const bad = [
    { username: "x1", email, password: "password1" },
    { username: "newuser", password: "password1" },
    { username: "newuser", email: "not-an-email", password: "password1" },
    { username: "newuser", email: { $ne: "" }, password: "password1" },
    { username: "newuser", email, password: "short" },
    { username: "9000000002", email, password: "password1" },
    { username: "new@user", email, password: "password1" },
    // A mobile number is optional, but checked when an older app sends one
    { username: "newuser", email, mobile: "1234567890", password: "password1" },
    { username: "newuser", email, mobile: { $ne: "" }, password: "password1" }
  ];

  for (const body of bad) {
    const result = await api("POST", "/api/auth/register", { body });
    assert.equal(result.status, 400, JSON.stringify(body));
  }

  for (const body of [
    { username: "ASHA", email, password: "password1" },
    { username: "newuser", email: "ASHA@test.example", password: "password1" },
    { username: "newuser", email, mobile: "9000000002", password: "password1" }
  ]) {
    const duplicate = await api("POST", "/api/auth/register", { body });
    assert.equal(duplicate.status, 409, JSON.stringify(body));
  }

  const login = (username, password) =>
    api("POST", "/api/auth/login", { body: { username, password } });

  assert.equal((await login("asha", "wrong-pass")).status, 401);
  assert.equal((await login("nobody", "password1")).status, 401);
  assert.equal((await login("ASHA", "password1")).data.user.role, "customer");
  assert.equal((await login("9000000002", "password1")).status, 200);
});

test("admin APIs reject customers and visitors", async () => {
  for (const url of ["dashboard", "orders", "payments", "records", "customers"]) {
    assert.equal((await api("GET", `/api/admin/${url}`)).status, 401);
    assert.equal(
      (await api("GET", `/api/admin/${url}`, { token: customer })).status,
      403
    );
  }

  const put = await api("PUT", "/api/admin/settings", {
    token: customer,
    body: { bwPrice: 0 }
  });
  assert.equal(put.status, 403);
});

test("inactive customers cannot login or use old tokens", async () => {
  const token = await register("temporary", "9000000004");
  const list = await api("GET", "/api/admin/customers", { token: admin });
  const id = list.data.find((user) => user.username === "temporary")._id;
  const set = (isActive) =>
    api("PATCH", `/api/admin/customers/${id}/status`, {
      token: admin,
      body: { isActive }
    });

  await set(false);
  assert.equal((await api("GET", "/api/auth/me", { token })).status, 401);

  const login = await api("POST", "/api/auth/login", {
    body: { username: "temporary", password: "password1" }
  });
  assert.equal(login.status, 403);

  await set(true);
  assert.equal((await api("GET", "/api/auth/me", { token })).status, 200);
});

test("profile and password changes need the current password", async () => {
  const token = await register("changer", "9000000005");
  const patch = (body) => api("PATCH", "/api/auth/me", { token, body });

  assert.equal(
    (await patch({ mobile: "9000000006", currentPassword: "nope" })).status,
    400
  );
  assert.equal(
    (await patch({ mobile: "9000000002", currentPassword: "password1" }))
      .status,
    409
  );
  assert.equal(
    (await patch({ mobile: "9000000006", currentPassword: "password1" })).data
      .user.mobile,
    "9000000006"
  );

  await new Promise((resolve) => setTimeout(resolve, 1100));
  const changed = await api("POST", "/api/auth/change-password", {
    token,
    body: { currentPassword: "password1", newPassword: "password2" }
  });
  assert.equal(changed.status, 200);
  assert.equal((await api("GET", "/api/auth/me", { token })).status, 401);
  assert.equal(
    (await api("GET", "/api/auth/me", { token: changed.data.token })).status,
    200
  );
});

test("uploads are checked and pages are counted by the server", async () => {
  const upload = await uploadPdf(customer, 7);
  assert.equal(upload.status, 201);
  assert.equal(upload.data.pages, 7);

  const form = new FormData();
  form.append(
    "document",
    new Blob(["<script>"], { type: "application/pdf" }),
    "fake.pdf"
  );
  assert.equal(
    (await api("POST", "/api/orders/upload", { token: customer, form })).status,
    400
  );

  const text = new FormData();
  text.append("document", new Blob(["hi"], { type: "text/plain" }), "a.txt");
  assert.equal(
    (await api("POST", "/api/orders/upload", { token: customer, form: text }))
      .status,
    400
  );
});

test("documents open only for their owner and the admin", async () => {
  const { fileUrl } = (await uploadPdf(customer, 1, "నోట్స్.pdf")).data;
  const link = (token) =>
    api("POST", "/api/files/link", { token, body: { fileUrl } });

  assert.equal((await api("GET", fileUrl)).status, 404);
  assert.equal((await link(other)).status, 404);

  for (const token of [customer, admin]) {
    const { url } = (await link(token)).data;
    const file = await api("GET", url);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "application/pdf");
    // A file link must not work as a login
    assert.equal(
      (await api("GET", "/api/auth/me", { token: url.split("/").pop() }))
        .status,
      401
    );
  }

  const traversal = await api("POST", "/api/files/link", {
    token: admin,
    body: { fileUrl: "/uploads/../.env" }
  });
  assert.equal(traversal.status, 404);

  // Another customer cannot print it either
  const stolen = await api("POST", "/api/orders/quote", {
    token: other,
    body: { items: [{ itemType: "xerox", fileUrl, copies: 1 }] }
  });
  assert.equal(stolen.status, 400);
});

test("printing prices are calculated by the server", async () => {
  const { fileUrl } = (await uploadPdf(customer, 7)).data;
  const quote = async (options) =>
    (
      await api("POST", "/api/orders/quote", {
        token: customer,
        body: { items: [{ itemType: "xerox", fileUrl, copies: 1, ...options }] }
      })
    ).data;

  assert.equal((await quote({})).total, 14);
  // The page count and price sent by the app are ignored
  assert.equal((await quote({ pages: 1, unitPrice: 0 })).total, 14);
  assert.equal((await quote({ copies: 3, sides: "double" })).total, 24);
  assert.equal((await quote({ color: "color", paperSize: "A3" })).total, 140);
  assert.equal((await quote({ pageRange: "1-3, 3, 7" })).total, 8);
  assert.equal((await quote({ binding: "spiral" })).total, 44);

  const urgent = await quote({ itemType: "fast_xerox" });
  assert.equal(urgent.urgentCharge, 20);
  assert.equal(urgent.total, 34);

  assert.match((await quote({ pageRange: "5-9" })).message, /between 1 and 7/);
  assert.match((await quote({ pageRange: "abc" })).message, /1-5, 8/);
  assert.match((await quote({ copies: 0 })).message, /Copies/);
});

test("settings change the prices", async () => {
  const { fileUrl } = (await uploadPdf(customer, 2)).data;
  const save = (body) =>
    api("PUT", "/api/admin/settings", { token: admin, body });

  assert.equal((await save({ bwPrice: -1 })).status, 400);
  assert.equal((await save({ bwPrice: 3, phone: "9000000001" })).status, 200);

  const quote = await api("POST", "/api/orders/quote", {
    token: customer,
    body: { items: [{ itemType: "xerox", fileUrl, copies: 1 }] }
  });
  assert.equal(quote.data.total, 6);
  assert.equal((await api("GET", "/api/settings")).data.phone, "9000000001");
  await save({ bwPrice: 2 });
});

test("cart to paid order to verified pickup", async () => {
  const { fileUrl } = (await uploadPdf(customer, 5)).data;

  assert.equal(
    (
      await api("POST", "/api/cart/items", {
        token: customer,
        body: { productId: pen._id, quantity: 11 }
      })
    ).status,
    400
  );
  await api("POST", "/api/cart/items", {
    token: customer,
    body: { productId: pen._id, quantity: 2 }
  });
  const cart = await api("POST", "/api/cart/services", {
    token: customer,
    body: { services: [{ itemType: "fast_xerox", fileUrl, copies: 2 }] }
  });
  assert.equal(cart.data.productTotal, 21);
  assert.equal(cart.data.printingTotal, 20);
  assert.equal(cart.data.urgentCharge, 20);
  assert.equal(cart.data.grandTotal, 61);

  const place = (expectedTotal) =>
    api("POST", "/api/orders", {
      token: customer,
      body: { fromCart: true, expectedTotal, instructions: "Staple it" }
    });

  assert.equal((await place(1)).status, 409);

  // A double tap creates one order
  const results = await Promise.all([place(61), place(61)]);
  assert.deepEqual(results.filter((r) => r.status === 201).length, 1);
  const { order } = results.find((r) => r.status === 201).data;
  assert.equal(order.total, 61);
  assert.equal(order.isUrgent, true);
  assert.equal(
    (await api("GET", "/api/cart", { token: customer })).data.itemCount,
    0
  );

  const orderUrl = `/api/orders/${order._id}`;
  const adminUrl = `/api/admin/orders/${order._id}`;
  const setStatus = (status) =>
    api("PATCH", `${adminUrl}/status`, { token: admin, body: { status } });
  const verify = (otp) =>
    api("POST", `${adminUrl}/verify-pickup-otp`, {
      token: admin,
      body: { otp }
    });

  assert.equal((await setStatus("confirmed")).status, 400);
  assert.equal((await api("GET", orderUrl, { token: other })).status, 404);

  // A forged payment is refused
  const session = await api("POST", `${orderUrl}/create-payment`, {
    token: customer
  });
  assert.equal(session.data.paymentOrder.amount, 6100);
  const forged = await api("POST", `${orderUrl}/verify-payment`, {
    token: customer,
    body: {
      razorpay_order_id: session.data.paymentOrder.id,
      razorpay_payment_id: "pay_x",
      razorpay_signature: "bad"
    }
  });
  assert.equal(forged.status, 400);
  assert.equal(
    (await api("GET", orderUrl, { token: customer })).data.paymentStatus,
    "failed"
  );

  // Paying twice reduces stock once
  assert.equal((await pay(customer, order._id)).status, 200);
  await api("POST", `${orderUrl}/payment-failed`, {
    token: customer,
    body: { reason: "late" }
  });
  const again = await api("POST", `${orderUrl}/create-payment`, {
    token: customer
  });
  assert.equal(again.data.paymentStatus, "paid");
  assert.equal((await Product.findById(pen._id)).stock, 8);

  assert.equal(
    (await api("POST", `${orderUrl}/pickup-otp`, { token: customer })).status,
    400
  );
  await setStatus("confirmed");
  await setStatus("preparing");
  const ready = await setStatus("ready");
  assert.equal(ready.data.order.status, "ready");
  assert.equal(ready.data.order.pickupOtpHash, undefined);
  assert.equal((await setStatus("picked_up")).status, 400);

  assert.equal((await verify("123456")).status, 400);
  assert.equal(
    (await api("POST", `${orderUrl}/pickup-otp`, { token: other })).status,
    400
  );
  const first = (
    await api("POST", `${orderUrl}/pickup-otp`, { token: customer })
  ).data.otp;
  const wrong = first === "111111" ? "222222" : "111111";
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await verify(wrong)).data.message, "Incorrect OTP");
  }
  // Locked after five wrong attempts, until the customer makes a new OTP
  assert.match((await verify(first)).data.message, /No valid OTP/);

  const { otp } = (
    await api("POST", `${orderUrl}/pickup-otp`, { token: customer })
  ).data;
  assert.equal((await verify(otp)).data.status, "picked_up");
  assert.equal((await verify(otp)).status, 400);
});

const orderPens = async (quantity, token = customer) =>
  (
    await api("POST", "/api/orders", {
      token,
      body: { items: [{ itemType: "product", product: pen._id, quantity }] }
    })
  ).data.order;

test("payment is recovered when the app never confirmed it", async () => {
  const order = await orderPens(1);
  const url = `/api/orders/${order._id}`;
  const session = await api("POST", `${url}/create-payment`, {
    token: customer
  });
  const id = session.data.paymentOrder.id;

  // The retry uses the same Razorpay order
  const retry = await api("POST", `${url}/create-payment`, { token: customer });
  assert.equal(retry.data.paymentOrder.id, id);

  attempts.set(id, [{ id: "pay_lost", status: "captured", method: "upi" }]);
  const cancel = await api("POST", `${url}/cancel`, { token: customer });
  assert.equal(cancel.status, 400);

  const checked = await api("POST", `${url}/check-payment`, {
    token: customer
  });
  assert.equal(checked.data.paymentStatus, "paid");
  assert.equal(checked.data.paymentMethod, "upi");

  // Refunded in the Razorpay dashboard
  attempts.set(id, [{ id: "pay_lost", status: "refunded" }]);
  const synced = await api(
    "POST",
    `/api/admin/orders/${order._id}/sync-payment`,
    { token: admin }
  );
  assert.equal(synced.data.paymentStatus, "refunded");
});

test("cancelling returns stock once, and unpaid orders can be cancelled", async () => {
  const before = (await Product.findById(pen._id)).stock;
  const paid = await orderPens(3);
  await pay(customer, paid._id);
  assert.equal((await Product.findById(pen._id)).stock, before - 3);

  const cancel = () =>
    api("PATCH", `/api/admin/orders/${paid._id}/status`, {
      token: admin,
      body: { status: "cancelled" }
    });
  assert.equal((await cancel()).status, 200);
  assert.equal((await cancel()).status, 400);
  assert.equal((await Product.findById(pen._id)).stock, before);

  const unpaid = await orderPens(1);
  const cancelled = await api("POST", `/api/orders/${unpaid._id}/cancel`, {
    token: customer
  });
  assert.equal(cancelled.data.status, "cancelled");
  assert.equal(
    (
      await api("POST", `/api/orders/${unpaid._id}/create-payment`, {
        token: customer
      })
    ).status,
    400
  );
});

test("cancelling after a shortage returns exactly what was taken", async () => {
  const add = async (name, stock) =>
    (
      await api("POST", "/api/products", {
        token: admin,
        body: { name, price: 5, stock }
      })
    ).data.product._id;
  const full = await add("Full stock", 5);
  const short = await add("Short stock", 3);
  const { order } = (
    await api("POST", "/api/orders", {
      token: customer,
      body: {
        items: [full, short].map((product) => ({
          itemType: "product",
          product,
          quantity: 2
        }))
      }
    })
  ).data;
  const url = `/api/orders/${order._id}`;
  const session = await api("POST", `${url}/create-payment`, {
    token: customer
  });

  // Sold at the counter while the customer was paying
  await Product.updateOne({ _id: short }, { stock: 1 });

  const id = session.data.paymentOrder.id;
  const paid = await api("POST", `${url}/verify-payment`, {
    token: customer,
    body: {
      razorpay_order_id: id,
      razorpay_payment_id: "pay_short",
      razorpay_signature: sign(`${id}|pay_short`, "razorpay-secret")
    }
  });
  const stocks = async () => [
    (await Product.findById(full)).stock,
    (await Product.findById(short)).stock
  ];

  assert.equal(paid.status, 200);
  assert.equal((await Order.findById(order._id)).stockShortage, true);
  assert.deepEqual(await stocks(), [3, 0]);

  await api("PATCH", `/api/admin/orders/${order._id}/status`, {
    token: admin,
    body: { status: "cancelled" }
  });
  assert.deepEqual(await stocks(), [5, 1]);

  await Product.deleteMany({ _id: { $in: [full, short] } });
});

test("stock is checked across duplicate lines and before payment", async () => {
  const { stock } = await Product.findById(pen._id);
  const line = { itemType: "product", product: pen._id, quantity: stock };
  const tooMany = await api("POST", "/api/orders/quote", {
    token: customer,
    body: { items: [line, { ...line, quantity: 1 }] }
  });
  assert.equal(tooMany.status, 400);

  const order = await orderPens(stock);
  await api("PATCH", `/api/admin/inventory/${pen._id}`, {
    token: admin,
    body: { change: -1 }
  });
  const payment = await api("POST", `/api/orders/${order._id}/create-payment`, {
    token: customer
  });
  assert.equal(payment.status, 400);
  assert.equal(
    (
      await api("PATCH", `/api/admin/inventory/${pen._id}`, {
        token: admin,
        body: { change: -1000 }
      })
    ).status,
    400
  );
});

test("webhook accepts only Razorpay's signature", async () => {
  const order = await orderPens(1);
  await api("POST", `/api/orders/${order._id}/create-payment`, {
    token: customer
  });
  const { paymentOrderId } = await Order.findById(order._id);
  const raw = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_hook", order_id: paymentOrderId } } }
  });
  const send = (signature) =>
    api("POST", "/api/payments/webhook", {
      raw,
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": signature
      }
    });

  assert.equal((await send("bad")).status, 400);
  assert.equal((await send(sign(raw, "webhook-secret"))).status, 200);
  assert.equal((await Order.findById(order._id)).paymentStatus, "paid");
});

test("browser checkout page verifies the payment", async () => {
  const order = await orderPens(1);
  const { url } = (
    await api("POST", `/api/orders/${order._id}/payment-link`, {
      token: customer
    })
  ).data;
  const page = await api("GET", url);
  assert.equal(page.status, 200);
  assert.match(page.data, /checkout\.razorpay\.com/);
  assert.doesNotMatch(page.data, /razorpay-secret/);

  const { paymentOrderId: id } = await Order.findById(order._id);
  const verify = (signature) =>
    api("POST", `${url}/verify`, {
      body: {
        razorpay_order_id: id,
        razorpay_payment_id: "pay_web",
        razorpay_signature: signature
      }
    });
  assert.equal((await verify("bad")).status, 400);
  assert.equal((await verify(sign(`${id}|pay_web`, "razorpay-secret"))).status, 200);
  assert.equal((await api("GET", "/api/payments/checkout/bad")).status, 403);
});

test("academic records: manage, filter, view and order", async () => {
  const create = (body) =>
    api("POST", "/api/admin/records", { token: admin, body });
  const details = {
    title: "DBMS Lab Record",
    subject: "DBMS",
    year: 2,
    semester: 1,
    branch: "CSE",
    price: 130,
    allowDownload: false
  };

  assert.equal((await create({ ...details, branch: "Magic" })).status, 400);
  const record = (await create(details)).data;

  const pdf = await PDFDocument.create();
  pdf.addPage();
  const form = new FormData();
  form.append(
    "document",
    new Blob([await pdf.save()], { type: "application/pdf" }),
    "dbms.pdf"
  );
  const withFile = await api("POST", `/api/admin/records/${record._id}/file`, {
    token: admin,
    form
  });
  files.push(withFile.data.fileUrl);

  const list = async (query) =>
    (await api("GET", `/api/records?${query}`, { token: customer })).data;
  assert.equal((await list("year=2&semester=1&branch=CSE")).length, 1);
  assert.equal((await list("year=2&semester=2&branch=CSE")).length, 0);
  assert.equal((await list("year=2"))[0].fileUrl, "");

  const open = () =>
    api("POST", "/api/files/link", {
      token: customer,
      body: { fileUrl: withFile.data.fileUrl }
    });
  assert.equal((await open()).status, 404);
  await api("PUT", `/api/admin/records/${record._id}`, {
    token: admin,
    body: { allowDownload: true }
  });
  assert.equal((await open()).status, 200);

  const order = await api("POST", "/api/orders", {
    token: customer,
    body: {
      items: [{ itemType: "record", record: record._id, quantity: 2 }]
    }
  });
  assert.equal(order.data.order.total, 260);

  await api("DELETE", `/api/admin/records/${record._id}`, { token: admin });
  assert.equal((await list("year=2")).length, 0);
});

test("categories and dashboard statistics", async () => {
  const add = (name) =>
    api("POST", "/api/admin/categories", { token: admin, body: { name } });
  const category = await add("Pens");
  assert.equal(category.status, 201);
  assert.equal((await add("pens")).status, 409);
  await api("DELETE", `/api/admin/categories/${category.data._id}`, {
    token: admin
  });
  assert.equal((await Product.findById(pen._id)).category, "");

  const { data } = await api("GET", "/api/admin/dashboard", { token: admin });
  const paid = await Order.find({ paymentStatus: "paid" });
  const revenue = paid.reduce((sum, order) => sum + order.total, 0);
  assert.equal(data.totalOrders, await Order.countDocuments());
  assert.equal(data.totalRevenue, Math.round(revenue * 100) / 100);
  assert.equal(data.recentOrders.length, 5);

  const reports = await api("GET", "/api/admin/reports", { token: admin });
  assert.equal(reports.data.totalRevenue, data.totalRevenue);
  assert.equal(reports.data.todayRevenue, data.totalRevenue);
  assert.equal(
    reports.data.stationeryRevenue +
      reports.data.xeroxRevenue +
      reports.data.fastXeroxRevenue +
      reports.data.recordRevenue,
    data.totalRevenue
  );
});

test("orders saved by the earlier version still work", async () => {
  const me = (await api("GET", "/api/auth/me", { token: customer })).data.user;
  const { insertedId } = await Order.collection.insertOne({
    customer: new mongoose.Types.ObjectId(me.id),
    items: [
      {
        itemType: "xerox",
        name: "Xerox / Printing",
        quantity: 1,
        unitPrice: 4,
        fileUrl: "/uploads/0a0a0a0a-old.pdf",
        printOptions: { pages: 2, copies: 1, color: "black_white", sides: "single" }
      }
    ],
    subtotal: 4,
    total: 4,
    paymentStatus: "paid",
    paymentProvider: "razorpay",
    paymentOrderId: "order_old",
    paymentId: "pay_old",
    status: "placed",
    createdAt: new Date("2026-12-01"),
    updatedAt: new Date("2026-12-01")
  });

  for (const status of ["confirmed", "ready"]) {
    const result = await api("PATCH", `/api/admin/orders/${insertedId}/status`, {
      token: admin,
      body: { status }
    });
    assert.equal(result.status, 200);
  }
  const { otp } = (
    await api("POST", `/api/orders/${insertedId}/pickup-otp`, {
      token: customer
    })
  ).data;
  const picked = await api(
    "POST",
    `/api/admin/orders/${insertedId}/verify-pickup-otp`,
    { token: admin, body: { otp } }
  );
  assert.equal(picked.data.status, "picked_up");

  const link = await api("POST", "/api/files/link", {
    token: admin,
    body: { fileUrl: "/uploads/0a0a0a0a-old.pdf" }
  });
  assert.match(link.data.message, /no longer stored/);
});

// ---- Password reset and notifications ----
// Only the SMTP and Expo servers are replaced; our own code runs unchanged.

const User = require("../models/User");
const Notification = require("../models/Notification");
const PasswordReset = require("../models/PasswordReset");
const PushToken = require("../models/PushToken");

const outside = { pushes: [], ticket: null };
const realFetch = globalThis.fetch;

globalThis.fetch = async (url, options) => {
  const { hostname } = new URL(url);

  if (hostname === "127.0.0.1") return realFetch(url, options);

  const body = JSON.parse(options.body);

  assert.equal(hostname, "exp.host");
  outside.pushes.push(...body);

  return Response.json({
    data: body.map(() => outside.ticket || { status: "ok", id: "ticket" })
  });
};

const SMTP = {
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "shop@example.com",
  SMTP_PASS: "smtp-password",
  EMAIL_FROM: '"SmartPrint" <shop@example.com>'
};
const useSmtp = () => Object.assign(process.env, SMTP);

const post = (path, body) => api("POST", `/api/auth/${path}`, { body });
const lastMail = () => mailbox.sent.at(-1);
const lastOtp = () => lastMail().text.match(/\b(\d{6})\b/)[1];
const wrongOtp = () => (lastOtp() === "111111" ? "222222" : "111111");
const STRONG = "NewPass@123";

const registerWithEmail = async (username, mobile, email) => {
  const { status, data } = await post("register", {
    username,
    mobile,
    email,
    password: "password1"
  });
  assert.equal(status, 201);
  return data.token;
};

// Let the resend cooldown pass
const passCooldown = (email) =>
  PasswordReset.updateOne(
    { email },
    { $set: { lastSentAt: new Date(Date.now() - 61000) } }
  );

async function until(check) {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.fail("Timed out");
}

test("accounts: register without a mobile number, login by email, older accounts still work", async () => {
  const signUp = (body) => post("register", { password: "password1", ...body });

  // Username, email and password only: any number of accounts
  for (const name of ["nomobile1", "nomobile2", "nomobile3"]) {
    const made = await signUp({ username: name, email: ` ${name.toUpperCase()}@Example.com ` });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.equal(made.data.user.mobile, "");
    assert.equal(made.data.user.email, `${name}@example.com`);
    assert.ok(!(await User.findOne({ username: name }).lean()).mobile);
  }

  // Two sign-ups with one email at the same moment: the database index
  // lets only one through
  const race = await Promise.all(
    ["racer1", "racer2"].map((username) =>
      signUp({ username, email: "race@example.com" })
    )
  );
  assert.deepEqual(race.map(({ status }) => status).sort(), [201, 409]);
  assert.equal(await User.countDocuments({ email: "race@example.com" }), 1);

  // Login by username or email, in any letter case
  const login = (username, password = "password1") =>
    post("login", { username, password });
  assert.equal((await login("nomobile1")).status, 200);
  assert.equal((await login("NoMobile2@EXAMPLE.com")).status, 200);
  assert.equal((await login("nomobile2@example.com", "wrong-pass")).status, 401);
  assert.equal((await login("ghost@example.com")).status, 401);

  // An account made before these changes: a mobile number and no email
  const hash = await require("bcryptjs").hash("password1", 4);
  await User.collection.insertOne({
    username: "olduser",
    mobile: "9400000001",
    passwordHash: hash,
    role: "customer",
    isActive: true,
    passwordChangedAt: null
  });
  assert.equal((await login("olduser")).status, 200);
  const old = await login("9400000001");
  assert.equal(old.status, 200);
  assert.equal(old.data.user.email, "");

  // It adds an email in Edit Profile, and keeps its number
  const patch = (body) =>
    api("PATCH", "/api/auth/me", {
      token: old.data.token,
      body: { currentPassword: "password1", ...body }
    });
  assert.equal((await patch({ email: "nomobile1@example.com" })).status, 409);
  assert.equal((await patch({ email: "bad" })).status, 400);
  const added = await patch({ email: "OldUser@Example.com" });
  assert.equal(added.data.user.email, "olduser@example.com");
  assert.equal(added.data.user.mobile, "9400000001");
  assert.equal((await login("olduser@example.com")).status, 200);

  // The email cannot be removed; the mobile number can
  assert.equal((await patch({ email: "" })).status, 400);
  assert.equal((await patch({ mobile: "" })).data.user.mobile, "");
  assert.equal((await patch({})).data.user.email, "olduser@example.com");
  assert.equal((await patch({ mobile: "9400000001" })).data.user.mobile, "9400000001");
  assert.equal((await patch({ mobile: "123" })).status, 400);
});

test("users: the old unique mobile index is replaced, nothing else changes", async () => {
  const real = { indexes: User.collection.indexes, dropIndex: User.collection.dropIndex };
  const realCreate = User.createIndexes;
  const dropped = [];
  let created = 0;
  const run = async (indexes) => {
    dropped.length = 0;
    created = 0;
    User.collection.indexes = async () => indexes;
    User.collection.dropIndex = async (name) => dropped.push(name);
    User.createIndexes = async () => (created += 1);
    await User.upgradeIndexes();
  };
  const realLog = console.log;
  console.log = () => {};

  try {
    // Before: required mobile with a plain unique index
    await run([
      { name: "_id_", key: { _id: 1 } },
      { name: "mobile_1", key: { mobile: 1 }, unique: true }
    ]);
    assert.deepEqual(dropped, ["mobile_1"]);
    assert.equal(created, 1);

    // Already upgraded: nothing is dropped
    await run([
      { name: "_id_", key: { _id: 1 } },
      {
        name: "mobile_1",
        key: { mobile: 1 },
        unique: true,
        partialFilterExpression: { mobile: { $type: "string" } }
      }
    ]);
    assert.deepEqual(dropped, []);
    assert.equal(created, 1);
  } finally {
    Object.assign(User.collection, real);
    User.createIndexes = realCreate;
    console.log = realLog;
  }

  // The model asks for partial unique indexes on email and mobile
  const wanted = User.schema.indexes().map(([key, options]) => [key, options]);
  for (const field of ["email", "mobile"]) {
    assert.ok(
      wanted.some(
        ([key, options]) =>
          key[field] === 1 &&
          options.unique &&
          options.partialFilterExpression?.[field]?.$type === "string"
      ),
      field
    );
  }
});

test("forgot password is refused without SMTP settings", async () => {
  for (const name of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"]) {
    useSmtp();
    delete process.env[name];
    const refused = await post("forgot-password", {
      email: "nobody@example.com"
    });
    assert.equal(refused.status, 503);
    assert.match(refused.data.message, /contact the shop/);
  }

  assert.equal(mailbox.sent.length, 0);
});

test("password reset: full flow by email", async () => {
  useSmtp();
  const email = "reset1@example.com";
  const mobile = "9100000001";
  const oldToken = await registerWithEmail("reset1", mobile, email);

  // Bad input
  for (const body of [{}, { email: "123" }, { email: { $ne: "" } }]) {
    assert.equal((await post("forgot-password", body)).status, 400);
  }

  // 1. A registered email receives an OTP
  const sent = await post("forgot-password", { email: "Reset1@Example.com" });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.expiresIn, 300);
  assert.equal(sent.data.resendIn, 60);
  assert.equal(lastMail().to, email);
  assert.equal(lastMail().from, SMTP.EMAIL_FROM);
  assert.match(lastOtp(), /^\d{6}$/);

  // The email: app name, OTP, expiry and a security warning
  for (const part of ["text", "html"]) {
    assert.match(lastMail()[part], /SmartPrint/);
    assert.ok(lastMail()[part].includes(lastOtp()));
    assert.match(lastMail()[part], /5 minutes/);
    assert.match(lastMail()[part], /never ask for this OTP/);
  }
  assert.equal(mailbox.settings.at(-1).requireTLS, true);

  // The OTP is never in the answer, and only a hash is saved
  assert.ok(!JSON.stringify(sent.data).includes(lastOtp()));
  const saved = await PasswordReset.findOne({ email }).lean();
  assert.ok(!JSON.stringify(saved).includes(lastOtp()));
  assert.equal(
    Math.round((saved.otpExpiresAt - saved.lastSentAt) / 60000),
    5
  );

  // 4. A wrong OTP
  const wrong = await post("verify-reset-otp", { email, otp: wrongOtp() });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.message, /Incorrect OTP\. 4 attempts left/);
  assert.equal(
    (await post("verify-reset-otp", { email, otp: "12ab" })).status,
    400
  );

  // A reset without a verified OTP is impossible
  assert.equal(
    (await post("reset-password", { newPassword: STRONG })).status,
    400
  );

  // 3. The right OTP
  const verified = await post("verify-reset-otp", { email, otp: lastOtp() });
  assert.equal(verified.status, 200);
  const { resetToken } = verified.data;
  assert.match(resetToken, /^[a-f0-9]{64}$/);

  // 12. An OTP works once
  assert.equal(
    (await post("verify-reset-otp", { email, otp: lastOtp() })).status,
    400
  );

  // Password strength, and tokens that are not real
  const reset = (token, newPassword) =>
    post("reset-password", { resetToken: token, newPassword });

  for (const weak of [
    "Sh@1",
    "newpass@123",
    "NEWPASS@123",
    "NewPass@abc",
    "NewPass1234",
    `Aa1@${"x".repeat(80)}`
  ]) {
    assert.equal((await reset(resetToken, weak)).status, 400, weak);
  }
  assert.match(
    (await reset(resetToken, "newpass123")).data.message,
    /an uppercase letter, a special character/
  );
  assert.equal((await reset("guess", STRONG)).status, 400);
  assert.equal((await reset("f".repeat(64), STRONG)).status, 400);
  assert.equal((await reset({ $ne: null }, STRONG)).status, 400);
  assert.equal((await reset(undefined, STRONG)).status, 400);

  // The old password again is refused, and does not use up the token
  await User.updateOne(
    { mobile },
    { $set: { passwordHash: await require("bcryptjs").hash("Old@Pass1", 4) } }
  );
  const same = await reset(resetToken, "Old@Pass1");
  assert.equal(same.status, 400);
  assert.match(same.data.message, /different/);

  // 8. Tokens count in whole seconds
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const done = await reset(resetToken, STRONG);
  assert.equal(done.status, 200);
  assert.match(done.data.message, /Password reset successful/);

  // 12. The reset token works once
  assert.equal((await reset(resetToken, "Other@Pass1")).status, 400);

  // 10, 11. Only the new password logs in
  const login = (password) => post("login", { username: mobile, password });
  assert.equal((await login("Old@Pass1")).status, 401);
  assert.equal((await login("password1")).status, 401);
  assert.equal((await login(STRONG)).status, 200);

  const user = await User.findOne({ mobile }).select("+passwordHash");
  assert.match(user.passwordHash, /^\$2/);
  assert.ok(!user.passwordHash.includes(STRONG));

  // Everything is cleared
  const after = await PasswordReset.findOne({ email }).lean();
  assert.equal(after.otpHash, null);
  assert.equal(after.resetTokenHash, null);

  // Devices logged in with the old password are logged out
  assert.equal(
    (await api("GET", "/api/auth/me", { token: oldToken })).status,
    401
  );
});

test("password reset: resend, cooldown, hourly limit, expiry and wrong attempts", async () => {
  useSmtp();
  const email = "reset2@example.com";
  await registerWithEmail("reset2", "9100000002", email);
  const send = () => post("forgot-password", { email });
  const resend = () => post("resend-reset-otp", { email });
  const verify = (otp) => post("verify-reset-otp", { email, otp });

  // Two taps at the same moment send one email
  const before = mailbox.sent.length;
  const both = await Promise.all([send(), send()]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 429]);
  assert.equal(mailbox.sent.length, before + 1);

  // Resend waits for the cooldown
  const early = await resend();
  assert.equal(early.status, 429);
  assert.ok(early.data.retryAfter > 50 && early.data.retryAfter <= 60);
  assert.equal(early.headers.get("retry-after"), String(early.data.retryAfter));

  // 5. Expired
  await PasswordReset.updateOne(
    { email },
    { $set: { otpExpiresAt: new Date(Date.now() - 1) } }
  );
  const expiredOtp = await verify(lastOtp());
  assert.equal(expiredOtp.status, 400);
  assert.match(expiredOtp.data.message, /expired/);

  // 6, 7. Resend gives a new OTP, and the old one stops working
  let first;
  do {
    first = lastOtp();
    await passCooldown(email);
    assert.equal((await resend()).status, 200);
  } while (first === lastOtp());
  assert.equal(lastMail().to, email);
  assert.equal((await verify(first)).status, 400);

  // After five wrong attempts even the right OTP is refused
  for (let i = 0; i < 4; i += 1) await verify(wrongOtp());
  assert.equal((await verify(lastOtp())).status, 400);

  // Five emails an hour, then a wait
  const sentThisHour = (await PasswordReset.findOne({ email })).sentCount;
  for (let i = sentThisHour; i < 5; i += 1) {
    await passCooldown(email);
    assert.equal((await send()).status, 200);
  }
  await passCooldown(email);
  const limited = await resend();
  assert.equal(limited.status, 429);
  assert.ok(limited.data.retryAfter > 3000);

  // An expired reset token is refused
  const { data } = await verify(lastOtp());
  await PasswordReset.updateOne(
    { email },
    { $set: { resetExpiresAt: new Date(Date.now() - 1) } }
  );
  assert.equal(
    (
      await post("reset-password", {
        resetToken: data.resetToken,
        newPassword: STRONG
      })
    ).status,
    400
  );
});

test("password reset does not reveal who has an account", async () => {
  useSmtp();
  const real = "hidden1@example.com";
  const unknown = "nobody-here@example.com";
  const inactive = "hidden2@example.com";
  await registerWithEmail("hidden1", "9100000010", real);
  await registerWithEmail("hidden2", "9100000011", inactive);
  await User.updateOne({ email: inactive }, { isActive: false });

  const before = mailbox.sent.length;
  const answers = [];

  // 2. Every address gets the same answers
  for (const email of [real, unknown, inactive]) {
    const steps = [
      await post("forgot-password", { email }),
      await post("resend-reset-otp", { email }),
      await post("verify-reset-otp", { email, otp: "000000" })
    ];
    answers.push(
      steps.map(({ status, data }) => [
        status,
        data.message.replace(/to \S+@example\.com/, "to ADDRESS"),
        Object.keys(data)
      ])
    );
  }

  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(answers[2], answers[0]);
  assert.equal(answers[0][0][0], 200);
  assert.match(answers[0][0][1], /If an account uses this email/);

  // Only the real account received an email
  assert.equal(mailbox.sent.length, before + 1);
  assert.equal(lastMail().to, real);

  // The same when the email service is down
  mailbox.works = false;
  const realError = console.error;
  console.error = () => {};

  try {
    for (const email of [real, unknown]) {
      await passCooldown(email);
      assert.equal((await post("forgot-password", { email })).status, 502);
    }
  } finally {
    console.error = realError;
    mailbox.works = true;
  }
});

test("password reset: email failures are reported and nothing secret is logged", async () => {
  useSmtp();
  const email = "reset3@example.com";
  await registerWithEmail("reset3", "9100000003", email);

  const logs = [];
  const realError = console.error;
  console.error = (...parts) => logs.push(parts.join(" "));
  mailbox.works = false;

  // The OTP that would have been sent
  let attempted;
  const realRandomInt = crypto.randomInt;
  crypto.randomInt = (...args) => (attempted = realRandomInt(...args));

  try {
    const failed = await post("forgot-password", { email });
    assert.equal(failed.status, 502);
    assert.match(failed.data.message, /Unable to send the OTP email/);
  } finally {
    crypto.randomInt = realRandomInt;
    console.error = realError;
    mailbox.works = true;
  }

  assert.equal(logs.length, 1);
  assert.match(logs[0], /EAUTH/);
  for (const secret of [String(attempted), email, SMTP.SMTP_PASS]) {
    assert.ok(!logs[0].includes(secret));
  }

  // The OTP that was never delivered does not work
  assert.equal(
    (await post("verify-reset-otp", { email, otp: String(attempted) })).status,
    400
  );

  // No waiting after a failure
  assert.equal((await post("forgot-password", { email })).status, 200);
  assert.equal(
    (await post("verify-reset-otp", { email, otp: lastOtp() })).status,
    200
  );
});

const order = async (token) =>
  (
    await api("POST", "/api/orders", {
      token,
      body: {
        items: [{ itemType: "product", product: pen._id, quantity: 1 }]
      }
    })
  ).data.order._id;

const setStatus = (id, status) =>
  api("PATCH", `/api/admin/orders/${id}/status`, {
    token: admin,
    body: { status }
  });

const inbox = async (token) =>
  (await api("GET", "/api/notifications", { token })).data;

test("notifications: every status once, only to the right customer", async () => {
  await api("PATCH", `/api/admin/inventory/${pen._id}`, {
    token: admin,
    body: { change: 100 }
  });
  const alice = await register("alice", "9200000001");
  const bob = await register("bobby", "9200000002");
  const device = { token: "ExponentPushToken[alice-1]", platform: "android" };

  assert.equal(
    (await api("POST", "/api/notifications/push-token", {
      token: alice,
      body: { ...device, token: "not-a-token" }
    })).status,
    400
  );
  for (const [token, name] of [[alice, "alice-1"], [bob, "bob-1"]]) {
    const saved = await api("POST", "/api/notifications/push-token", {
      token,
      body: { ...device, token: `ExponentPushToken[${name}]` }
    });
    assert.equal(saved.status, 200);
    assert.ok(!JSON.stringify(saved.data).includes("ExponentPushToken"));
  }

  outside.pushes.length = 0;
  const id = await order(alice);
  await pay(alice, id);
  await pay(alice, id).catch(() => {}); // Already paid
  await api("POST", `/api/orders/${id}/check-payment`, { token: alice });

  for (const status of ["confirmed", "preparing", "ready"]) {
    assert.equal((await setStatus(id, status)).status, 200);
    assert.equal((await setStatus(id, status)).status, 400);
  }

  const { otp } = (
    await api("POST", `/api/orders/${id}/pickup-otp`, { token: alice })
  ).data;
  await api("POST", `/api/admin/orders/${id}/verify-pickup-otp`, {
    token: admin,
    body: { otp }
  });

  const { notifications, unreadCount } = await inbox(alice);
  assert.deepEqual(
    notifications.map(({ type }) => type).reverse(),
    ["placed", "paid", "confirmed", "preparing", "ready", "picked_up"]
  );
  assert.equal(unreadCount, 6);
  assert.ok(!("eventKey" in notifications[0]));

  await until(() => outside.pushes.length >= 6);
  assert.equal(outside.pushes.length, 6);
  assert.ok(outside.pushes.every(({ to }) => to === device.token));
  const ready = outside.pushes.find(({ title }) => title.includes("Ready"));
  assert.equal(ready.title, "Your SmartPrint Order is Ready!");
  assert.equal(ready.data.orderId, id);
  assert.equal(ready.channelId, "orders");

  // Bob sees nothing and cannot touch Alice's notifications
  assert.equal((await inbox(bob)).notifications.length, 0);
  const path = `/api/notifications/${notifications[0]._id}/read`;
  assert.equal((await api("PATCH", path, { token: bob })).status, 404);
  await api("POST", "/api/notifications/read-all", { token: bob });
  assert.equal((await inbox(alice)).unreadCount, 6);

  assert.equal(
    (await api("PATCH", path, { token: alice })).data.unreadCount,
    5
  );
  assert.equal(
    (await api("POST", "/api/notifications/read-all", { token: alice })).data
      .unreadCount,
    0
  );

  // Visitors and admins have no customer notifications
  assert.equal((await api("GET", "/api/notifications")).status, 401);
  assert.equal(
    (await api("GET", "/api/notifications", { token: admin })).status,
    403
  );
  assert.equal(
    (await api("POST", "/api/notifications/push-token", {
      token: admin,
      body: device
    })).status,
    403
  );
});

test("notifications: cancelled orders, and an order that is ready again", async () => {
  const carol = await register("carol", "9200000003");
  const unpaid = await order(carol);
  await api("POST", `/api/orders/${unpaid}/cancel`, { token: carol });

  const paid = await order(carol);
  await pay(carol, paid);
  for (const status of ["ready", "preparing", "ready", "cancelled"]) {
    await setStatus(paid, status);
  }

  const { notifications } = await inbox(carol);
  assert.deepEqual(
    notifications.map(({ type }) => type).reverse(),
    ["placed", "cancelled", "placed", "paid", "ready", "preparing", "ready", "cancelled"]
  );
  assert.match(notifications[0].body, /refund/);
});

test("push tokens follow the login, and dead tokens are removed", async () => {
  const dave = await register("dave", "9200000004");
  const erin = await register("erin", "9200000005");
  const token = "ExponentPushToken[shared-phone]";
  const save = (login) =>
    api("POST", "/api/notifications/push-token", {
      token: login,
      body: { token, platform: "android" }
    });

  // The second customer logs in on the same phone
  await save(dave);
  await save(erin);
  assert.equal(await PushToken.countDocuments({ token }), 1);
  outside.pushes.length = 0;
  await order(dave);
  await order(erin);
  await until(() => outside.pushes.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(outside.pushes.length, 1);

  // Logout
  await api("DELETE", "/api/notifications/push-token", {
    token: erin,
    body: { token }
  });
  assert.equal(await PushToken.countDocuments({ token }), 0);

  // Uninstalled app
  await save(dave);
  outside.ticket = {
    status: "error",
    details: { error: "DeviceNotRegistered" }
  };
  await order(dave);
  await until(async () => (await PushToken.countDocuments({ token })) === 0);
  outside.ticket = null;

  // A password change logs other devices out, also for notifications
  await save(dave);
  await api("POST", "/api/auth/change-password", {
    token: dave,
    body: { currentPassword: "password1", newPassword: "password2" }
  });
  assert.equal(await PushToken.countDocuments({ token }), 0);
});

test("orders and payments work even when notifications fail", async () => {
  const frank = await register("frank", "9200000006");
  const { create } = Notification;
  const realError = console.error;
  Notification.create = async () => {
    throw new Error("database problem");
  };
  console.error = () => {};

  try {
    const id = await order(frank);
    assert.equal((await pay(frank, id)).data.paymentStatus, "paid");
    assert.equal((await setStatus(id, "ready")).status, 200);
  } finally {
    Notification.create = create;
    console.error = realError;
  }
});
