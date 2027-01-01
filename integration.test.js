import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import mongoose from "mongoose";
import market, { listingDates } from "./src/routes/market.js";
import billing from "./src/routes/billing.js";
import User from "./src/models/Dealer.model.js";
import Shop from "./src/models/Shop.model.js";
import { OAuth2Client } from "google-auth-library";
import bcrypt from "bcryptjs";
import axios from "axios";
import { googleLogin, login } from "./src/controllers/auth.controller.js";
import {
  allowance,
  Category,
  hasCapacity,
  Listing,
  monthlyUsage,
  Plan,
} from "./src/models/market.js";

test("Google signs in directly for a verified hosted address and preserves password sign-in", async (t) => {
  const previous = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "test-client";
  t.after(() => {
    if (previous === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous;
  });
  const profile = {
    sub: "google-user",
    email: "test@example.com",
    email_verified: true,
  };
  const account = {
    id: "owner",
    _id: "owner",
    email: profile.email,
    isVerified: true,
    role: "shop_owner",
    password: await bcrypt.hash("existing-password", 4),
  };
  t.mock.method(
    OAuth2Client.prototype,
    "verifyIdToken",
    async ({ idToken, audience }) => {
      if (audience !== "test-client" || idToken !== "valid")
        throw Error("invalid token");
      return { getPayload: () => profile };
    },
  );
  t.mock.method(User, "findOne", async () => account);
  t.mock.method(User, "exists", async () => null);
  const update = t.mock.method(
    User,
    "findOneAndUpdate",
    async (filter, change) => {
      assert.equal(filter._id, account.id);
      assert.equal(filter.password, account.password);
      assert.equal(filter.isVerified, true);
      assert.deepEqual(filter.googleId.$in, [null, ""]);
      assert.deepEqual(change, { $set: { googleId: profile.sub } });
      return Object.assign(account, change.$set);
    },
  );
  const session = { cookie: {}, regenerate: (cb) => cb(), save: (cb) => cb() };
  const res = { json: (data) => data };
  const google = (body = {}) =>
    googleLogin({ body: { credential: "valid", ...body }, session }, res);
  await assert.rejects(google({ credential: "invalid" }), { status: 401 });
  // A third-party address alone must not grant access to a local account.
  await assert.rejects(google(), { status: 403 });
  profile.hd = "example.com";
  profile.email_verified = false;
  await assert.rejects(google(), { status: 401 });
  profile.email_verified = true;
  account.suspended = true;
  await assert.rejects(google(), { status: 403 });
  account.suspended = false;
  account.role = "superadmin";
  await assert.rejects(google(), { status: 403 });
  account.role = "shop_owner";
  assert.equal(update.mock.callCount(), 0);
  assert.equal(session.uid, undefined);
  await google({ role: "individual" });
  assert.equal(session.uid, "owner");
  assert.equal(session.role, "shop_owner");
  delete session.uid;
  await google();
  assert.equal(session.uid, "owner");
  assert.equal(update.mock.callCount(), 1);
  profile.sub = "other-google-user";
  await assert.rejects(google(), { status: 403 });
  assert.equal(account.googleId, "google-user");
  delete session.uid;
  await login(
    { body: { email: account.email, password: "existing-password" }, session },
    res,
  );
  assert.equal(session.uid, "owner");
});

test("verified Gmail links and signs in without OTP even on a pending account", async (t) => {
  const previous = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "test-client";
  t.after(() => {
    if (previous === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous;
  });
  const profile = {
    sub: "subject",
    email: "example@gmail.com",
    email_verified: true,
  };
  const user = {
    _id: "id",
    id: "id",
    role: "individual",
    email: profile.email,
    password: await bcrypt.hash("valid-password", 4),
    isVerified: false,
  };
  t.mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({
    getPayload: () => profile,
  }));
  t.mock.method(User, "findOne", async () => user);
  t.mock.method(User, "exists", async () => null);
  const mail = t.mock.method(axios, "post", async () => ({}));
  t.mock.method(User, "findOneAndUpdate", async (filter, update) => {
    assert.equal(filter.isVerified, false);
    assert.equal(update.$unset.otp, 1);
    assert.equal(update.$unset.password, 1);
    assert.equal(update.$inc.version, 1);
    delete user.password;
    return Object.assign(user, update.$set);
  });
  const req = {
    body: { credential: "google" },
    session: { cookie: {}, regenerate: (cb) => cb(), save: (cb) => cb() },
  };
  const res = { json: (data) => data };
  await googleLogin(req, res);
  assert.equal(user.isVerified, true);
  assert.equal(user.googleId, profile.sub);
  assert.equal(req.session.uid, "id");
  assert.equal(user.password, undefined);
  user.isVerified = false;
  delete req.session.uid;
  req.body = { credential: "google" };
  await googleLogin(req, res);
  assert.equal(req.session.uid, "id");
  assert.equal(mail.mock.callCount(), 0);
});

test("password login requests verification and clears failed email cooldowns", async (t) => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = "test-secret";
  t.after(() => {
    if (previous === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previous;
  });
  const email = "example@example.com",
    password = "existing-password";
  const user = {
    _id: "id",
    email,
    password: await bcrypt.hash(password, 4),
    isVerified: false,
  };
  t.mock.method(User, "findOne", async () => user);
  let pending;
  t.mock.method(User, "updateOne", async (filter, update) => {
    if (update.$unset) {
      assert.equal(filter.otp, pending);
      assert.equal(update.$unset.sentAt, 1);
      pending = undefined;
    } else if (pending) return { modifiedCount: 0 };
    else pending = update.$set.otp;
    return { modifiedCount: 1 };
  });
  let failed = true;
  const mail = t.mock.method(axios, "post", async () => {
    if (failed) throw Error("delivery failed");
  });
  const signIn = () =>
    login({ body: { email, password } }, { json: (data) => data });
  await assert.rejects(signIn(), { status: 503 });
  failed = false;
  assert.deepEqual(await signIn(), { verify: email, recentCode: false });
  assert.deepEqual(await signIn(), { verify: email, recentCode: true });
  assert.equal(mail.mock.callCount(), 2);
});

test("the monthly counter changes at midnight IST across years", () => {
  const u = { postingMonth: "2026-12", monthlyPosts: 5 };
  const before = monthlyUsage(u, new Date("2026-12-31T18:29:59.999Z"));
  assert.equal(before.used, 5);
  assert.equal(before.reset.toISOString(), "2026-12-31T18:30:00.000Z");
  assert.equal(monthlyUsage(u, before.reset).used, 0);
  assert.equal(monthlyUsage(u, before.reset).month, "2027-01");
});

test("both dates are required, inclusive in India and unrestricted in length", () => {
  const start = "2090-01-01",
    end = "2092-12-31";
  assert.equal(
    listingDates({ start, end }).start.toISOString(),
    "2089-12-31T18:30:00.000Z",
  );
  assert.equal(
    listingDates({ start, end: start }).end.toISOString(),
    "2090-01-01T18:29:59.999Z",
  );
  for (const body of [
    { start },
    { end },
    { start: end, end: start },
    { start: "2090-02-31", end },
    { start: "2000-01-01", end: "2001-01-01" },
  ])
    assert.throws(() => listingDates(body), { status: 400 });
});

test("capacity depends on simultaneous posts, including scheduled overlaps", () => {
  const intervals = [
    { start: 1, end: 5 },
    { start: 5, end: 9 },
  ];
  assert.equal(hasCapacity(intervals, 2, 8, 2), true);
  assert.equal(hasCapacity(intervals, 0, 8, 1), false);
  assert.equal(hasCapacity(intervals, 9, 12, 1), true);
  for (const limit of [5, 15])
    assert.equal(
      hasCapacity(Array(limit).fill(intervals[0]), 2, 3, limit),
      false,
    );
});

test("checkout and confirmation are unavailable", async () => {
  const app = express().use("/billing", billing);
  for (const action of ["checkout", "confirm"])
    await request(app)
      .post("/billing/" + action)
      .expect(403);
});

function query(result) {
  return {
    select() {
      return this;
    },
    session() {
      return this;
    },
    lean: async () => result,
  };
}

test("free defaults replace existing trial snapshots and counters", async (t) => {
  t.mock.method(Plan, "findById", () => query(null));
  for (const [role, posts, images, shops] of [
    ["individual", 5, 3, 0],
    ["shop_owner", 15, 5, 1],
  ]) {
    const { plan, used } = await allowance({
      role,
      used: 99,
      trialEnd: new Date(0),
      plan: { posts: 99 },
    });
    assert.deepEqual(
      [plan.posts, plan.images, plan.shops, used],
      [posts, images, shops, 0],
    );
  }
});

test("shop edits are owner-only and sync the public location without changing approval", async (t) => {
  const owner = new User({ role: "shop_owner" });
  const shop = new Shop({
    dealerId: owner._id,
    name: "Original",
    isVerified: true,
    status: "approved",
    shopImage: "existing.jpg",
  });
  t.mock.method(User, "findOne", async () => owner);
  t.mock.method(Shop, "findOne", async (filter) =>
    shop._id.equals(filter._id) && owner._id.equals(filter.dealerId)
      ? shop
      : null,
  );
  t.mock.method(mongoose.connection, "transaction", async (fn) => fn(null));
  const save = t.mock.method(Shop, "updateOne", async () => ({
    matchedCount: 1,
  }));
  const sync = t.mock.method(Listing, "updateMany", async () => ({}));
  const app = express()
    .use((req, res, next) => {
      req.session = {
        uid: owner.id,
        role: owner.role,
        version: 0,
        until: Date.now() + 60000,
      };
      next();
    })
    .use(market)
    .use((e, req, res, next) => res.status(e.status || 500).send(e.message));
  const edit = (id, lat = "11") =>
    request(app)
      .post("/shops/" + id + "/edit")
      .field({
        name: "New shop",
        category: "Other",
        street: "Market Road",
        city: "Namakkal",
        state: "Tamil Nadu",
        country: "India",
        pincode: "637001",
        lat,
        lng: "78",
        status: "rejected",
        isVerified: "false",
        dealerId: "other",
      });
  await edit(new mongoose.Types.ObjectId()).expect(404);
  await edit(shop.id, "91").expect(400);
  assert.equal(save.mock.callCount(), 0);
  await edit(shop.id).expect(200);
  const [filter, update] = save.mock.calls[0].arguments;
  assert.ok(owner._id.equals(filter.dealerId));
  assert.deepEqual(Object.keys(update.$set).sort(), [
    "address",
    "category",
    "location",
    "name",
  ]);
  assert.equal(update.$set.name, "New shop");
  const [scope, changes] = sync.mock.calls[0].arguments;
  assert.deepEqual(scope, { shop: shop._id, owner: owner._id });
  assert.equal(changes.$set.area, "New shop, Market Road, Namakkal");
  assert.deepEqual([...changes.$set.location.coordinates], [78, 11]);
});

test("publishing, archiving, editing and rescheduling enforce separate limits", async (t) => {
  const u = {
    _id: "owner",
    role: "individual",
    trialStart: new Date(0),
    version: 0,
  };
  const p = {
    _id: "listing",
    owner: u._id,
    status: "draft",
    category: "Jobs",
    images: [],
    ...listingDates({ start: "2090-01-01", end: "2090-12-31" }),
    async save() {},
  };
  let others = [];
  t.mock.method(mongoose.connection, "transaction", async (fn) => fn(null));
  t.mock.method(User, "findOne", async () => u);
  t.mock.method(User, "findById", () => ({ session: async () => u }));
  t.mock.method(User, "updateOne", async (_, update) =>
    Object.assign(u, update.$set),
  );
  t.mock.method(Plan, "findById", () => query(null));
  t.mock.method(Listing, "findOne", () => ({ session: async () => p }));
  t.mock.method(Listing, "find", () => query(others));
  t.mock.method(Category, "exists", () => ({ session: async () => true }));
  const app = express()
    .use(express.json())
    .use((req, res, next) => {
      req.session = {
        uid: u._id,
        until: Date.now() + 60000,
        version: 0,
        role: u.role,
      };
      next();
    })
    .use(market)
    .use((e, req, res, next) => res.status(e.status || 500).send(e.message));
  const post = (action, body = {}) =>
    request(app)
      .post("/posts/listing/" + action)
      .send(body);
  p.images = Array(4).fill("photo");
  await post("publish").expect(409);
  p.images = [];
  await post("publish").expect(200);
  assert.equal(u.monthlyPosts, 1);
  others = Array(5).fill(
    listingDates({ start: "2091-01-01", end: "2091-12-31" }),
  );
  await post("edit", { start: "2090-01-01", end: "2091-02-01" }).expect(409);
  await post("edit", { start: "2090-01-01", end: "2090-02-01" }).expect(200);
  await post("archive").expect(200);
  assert.equal(u.monthlyPosts, 1);
  await post("publish").expect(200);
  assert.equal(u.monthlyPosts, 2);
  await post("archive").expect(200);
  u.monthlyPosts = 5;
  await post("publish").expect(409);
  u.postingMonth = "2000-01";
  await post("publish").expect(200);
  assert.equal(u.monthlyPosts, 1);

  await t.test("shop offers can change or clear the original price", async () => {
    u.role = "shop_owner";
    p.shop = "shop";
    p.original = 60000;
    const offer = { title: "Scooter", price: "55000" };
    await post("edit", { ...offer, original: "65000" }).expect(200);
    assert.equal(p.original, "65000");
    assert.equal(p.price, "55000");
    await post("edit", offer).expect(200);
    assert.equal(p.original, "65000");
    await post("edit", { ...offer, original: "" }).expect(200);
    assert.equal(p.original, undefined);
  });
});
