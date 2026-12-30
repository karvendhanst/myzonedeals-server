import mongoose from "mongoose";
const { Schema, model } = mongoose;
const id = Schema.Types.ObjectId;
const post = new Schema(
  {
    owner: { type: id, index: true, required: true },
    shop: id,
    category: { type: String, required: true },
    title: { type: String, required: true, trim: true, maxLength: 120 },
    description: { type: String, maxLength: 1500 },
    area: { type: String, required: true, maxLength: 180 },
    contact: { type: String, match: /^\d{10}$/ },
    price: { type: Number, min: 0 },
    original: { type: Number, min: 0 },
    images: [String],
    kind: String,
    details: String,
    location: {
      type: { type: String, default: "Point" },
      coordinates: [Number],
    },
    status: { type: String, default: "draft", index: true },
    start: { type: Date, required: true },
    end: { type: Date, required: true },
    views: { type: Number, default: 0 },
    contacts: { type: Number, default: 0 },
    reports: { type: Number, default: 0 },
    reason: String,
  },
  { timestamps: true, optimisticConcurrency: true },
);
post.index({ location: "2dsphere" });
post.index({ status: 1, end: 1 });
export const Listing = model("Listing", post);
export const Plan = model(
  "Plan",
  new Schema({
    _id: String,
    role: String,
    name: String,
    price: { type: Number, min: 0 },
    posts: { type: Number, min: 1 },
    images: { type: Number, min: 1, max: 10 },
    shops: Number,
    days: Number,
  }),
);
export const Category = model("Category", {
  name: { type: String, required: true, unique: true },
  enabled: Boolean,
});
export const Order = model(
  "Order",
  new Schema({
    _id: String,
    eventTime: Number,
    user: id,
    plan: Object,
    status: String,
    created: Date,
  }),
);
export const Invoice = model(
  "Invoice",
  new Schema({
    _id: String,
    user: id,
    subscription: String,
    amount: Number,
    buyer: String,
    email: String,
    issuer: String,
    plan: String,
    start: Date,
    end: Date,
    issued: Date,
    refunded: Number,
  }),
);
export const Audit = model("Audit", { actor: id, action: String, date: Date });
export const defaults = [
  "Rentals",
  "Buy & Sell",
  "Vehicles",
  "Events",
  "Services",
  "Jobs",
  "Education",
  "Community",
  "Lost & Found",
  "Giveaways",
  "Other",
];
const planDefaults = [
  {
    _id: "individualFree",
    role: "individual",
    name: "Individual",
    price: 0,
    posts: 5,
    images: 3,
    shops: 0,
  },
  {
    _id: "shop_ownerFree",
    role: "shop_owner",
    name: "Business",
    price: 0,
    posts: 15,
    images: 5,
    shops: 1,
  },
];
export const freeIds = planDefaults.map((plan) => plan._id);
export async function seed() {
  await Promise.all([
    Category.bulkWrite(
      defaults.map((name) => ({
        updateOne: {
          filter: { name },
          update: { $setOnInsert: { enabled: true } },
          upsert: true,
        },
      })),
    ),
    Plan.bulkWrite(
      planDefaults.map((plan) => ({
        updateOne: {
          filter: { _id: plan._id },
          update: { $setOnInsert: plan },
          upsert: true,
        },
      })),
    ),
  ]);
}
export async function catalog() {
  let [plans, categories] = await Promise.all([
    Plan.find({ _id: { $in: freeIds } }),
    Category.find().sort({ name: 1 }),
  ]);
  if (
    !categories.length ||
    planDefaults.some((d) => !plans.some((p) => p.id === d._id))
  ) {
    await seed();
    [plans, categories] = await Promise.all([
      Plan.find({ _id: { $in: freeIds } }),
      Category.find().sort({ name: 1 }),
    ]);
  }
  return { plans, categories: categories.filter((c) => c.enabled) };
}
export function monthlyUsage(u, now = new Date()) {
  const offset = 330 * 60000;
  const local = new Date(+now + offset);
  const month = local.toISOString().slice(0, 7);
  const reset = new Date(
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - offset,
  );
  return {
    month,
    reset,
    used: u.postingMonth === month ? u.monthlyPosts || 0 : 0,
  };
}

export async function allowance(u, session = null, now = new Date()) {
  const defaults = planDefaults.find((p) => p.role === u.role);
  const plan =
    (await Plan.findById(defaults._id).session(session).lean()) || defaults;
  return {
    plan,
    ...monthlyUsage(u, now),
    subscription: u.subscription,
    cancelled: u.cancelled,
  };
}

// Check the entire proposed interval, including future scheduled listings.
// An end at a given instant frees a slot before another listing starts.
export function hasCapacity(intervals, start, end, limit) {
  const events = [];
  for (const item of intervals) {
    if (item.start >= end || item.end <= start) continue;
    events.push([Math.max(+start, +item.start), 1], [+item.end, -1]);
  }
  events.sort(([a, x], [b, y]) => a - b || x - y);
  let active = 0;
  return !events.some(([, change]) => (active += change) >= limit);
}

export const Ticket = model(
  "Ticket",
  new Schema(
    {
      email: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
        maxLength: 254,
      },
      subject: {
        type: String,
        enum: [
          "Billing and refunds",
          "Listing help",
          "Account access",
          "Privacy",
          "Other",
        ],
        required: true,
      },
      message: { type: String, trim: true, required: true, maxLength: 1600 },
      closed: { type: Boolean, default: false },
    },
    { timestamps: true },
  ),
);
