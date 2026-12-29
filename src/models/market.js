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
    start: Date,
    end: Date,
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
const planDefaults = Object.entries({
  individual: [
    ["Trial", 0, 3, 3, 0],
    ["Basic", 19, 5, 5, 0],
    ["Plus", 39, 15, 8, 0],
    ["Pro", 79, 40, 10, 0],
  ],
  shop_owner: [
    ["Trial", 0, 5, 5, 1],
    ["Starter", 49, 15, 5, 1],
    ["Growth", 99, 40, 8, 3],
    ["Premium", 199, 100, 10, 5],
  ],
}).flatMap(([role, rows]) =>
  rows.map(([name, price, posts, images, shops]) => ({
    _id: role + name,
    name,
    role,
    price,
    posts,
    images,
    shops,
    days: 30,
  })),
);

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
    Plan.find().sort({ price: 1 }),
    Category.find().sort({ name: 1 }),
  ]);
  if (
    !categories.length ||
    planDefaults.some((d) => !plans.some((p) => p.id === d._id))
  ) {
    await seed();
    [plans, categories] = await Promise.all([
      Plan.find().sort({ price: 1 }),
      Category.find().sort({ name: 1 }),
    ]);
  }
  return { plans, categories: categories.filter((c) => c.enabled) };
}
export async function allowance(u) {
  // Keep the purchased or activated snapshot. Never replace paid access with a free trial.
  let plan = u.plan;
  if (!plan && u.subscription)
    plan = (await Order.findOne({ _id: u.subscription, user: u._id }).lean())
      ?.plan;
  if (!plan && !u.paidUntil && !u.subscription) {
    const trial = planDefaults.find((p) => p.role === u.role && p.price === 0);
    if (trial) plan = (await Plan.findById(trial._id).lean()) || trial;
  }
  if (!plan)
    throw Object.assign(new Error("Plan unavailable"), {
      status: 503,
      publicMessage:
        "Unable to load your subscription. Please retry or contact support.",
    });
  const end = u.paidUntil || u.trialEnd;
  return {
    plan,
    end,
    expired: !!end && end <= new Date(),
    used: u.used || 0,
    cancelled: u.cancelled,
    subscription: u.subscription,
  };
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
