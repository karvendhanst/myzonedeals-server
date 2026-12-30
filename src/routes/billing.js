import { readFileSync } from "node:fs";
import { Router } from "express";
import Razorpay from "razorpay";
import PDFDocument from "pdfkit";
import { timingSafeEqual, createHmac } from "node:crypto";
import mongoose from "mongoose";
import { Invoice, Order, Plan } from "../models/market.js";
import User from "../models/Dealer.model.js";
import { protect, fail } from "../middleware/auth.middleware.js";
import { sendEmail } from "../utils/sendEmail.js";
const logo = readFileSync(
  new URL("../templates/myzonedeals-logo.png", import.meta.url),
);
const r = Router();
const env = process.env;
function gateway() {
  if (
    !env.RAZORPAY_KEY_ID ||
    !env.RAZORPAY_KEY_SECRET ||
    !env.RAZORPAY_WEBHOOK_SECRET ||
    !env.INVOICE_ISSUER
  )
    fail(503, "Payments are not configured yet. No payment was taken.");
  return new Razorpay({
    key_id: env.RAZORPAY_KEY_ID,
    key_secret: env.RAZORPAY_KEY_SECRET,
  });
}
function check(body, sig, key) {
  if (
    !key ||
    !sig ||
    !/^[a-f0-9]{64}$/.test(sig) ||
    !timingSafeEqual(
      createHmac("sha256", key).update(body).digest(),
      Buffer.from(sig, "hex"),
    )
  )
    fail(400, "Invalid signature.");
}
// Free launch: retain cancellation and invoice access for existing customers.
r.use(["/checkout", "/confirm"], (req, res) =>
  res.status(403).json({ message: "Publishing is free. Checkout is disabled." }),
);
r.use(protect);
r.post("/checkout", async (req, res) => {
  const api = gateway(),
    u = req.user;
  const plan = await Plan.findOne({
    _id: String(req.body.plan),
    role: u.role,
    price: { $gt: 0 },
  }).lean();
  if (!plan || plan.price !== req.body.price)
    fail(409, "Please refresh pricing.");
  if (u.paidUntil > Date.now()) fail(409, "Your current plan is still active.");
  const active = await Order.findOne({
    user: u._id,
    status: { $in: ["active", "authenticated", "pending", "halted"] },
  });
  if (active)
    fail(409, "A subscription already exists. Check your payment status.");
  if (
    !(await User.updateOne(
      {
        _id: u._id,
        $or: [{ checkoutUntil: null }, { checkoutUntil: { $lt: new Date() } }],
      },
      { checkoutUntil: new Date(Date.now() + 90000) },
    ).then((x) => x.modifiedCount))
  )
    fail(409, "Checkout already in progress.");
  try {
    let order = await Order.findOne({
      user: u._id,
      status: "created",
      created: { $gt: new Date(Date.now() - 850000) },
    });
    if (
      order &&
      (order.plan._id !== plan._id || order.plan.price !== plan.price)
    )
      fail(409, "Your previous checkout is open. Retry after 15 minutes.");
    if (!order) {
      const provider = await api.plans.create({
        period: "monthly",
        interval: 1,
        item: {
          name: "MyZoneDeals " + plan.name,
          amount: plan.price * 100,
          currency: "INR",
        },
      });
      const sub = await api.subscriptions.create({
        plan_id: provider.id,
        total_count: 120,
        quantity: 1,
        expire_by: Math.floor(Date.now() / 1000) + 900,
      });
      order = await Order.create({
        _id: sub.id,
        user: u._id,
        plan,
        status: "created",
        created: new Date(),
      });
    }
    res.json({ key: env.RAZORPAY_KEY_ID, subscription_id: order.id });
  } finally {
    await u.updateOne({ $unset: { checkoutUntil: 1 } });
  }
});
r.post("/confirm", async (req, res) => {
  const {
    razorpay_payment_id: p,
    razorpay_subscription_id: s,
    razorpay_signature: sig,
  } = req.body;
  const order = await Order.findOne({ _id: String(s), user: req.user._id });
  if (!order) fail(404, "Unknown subscription.");
  check(p + "|" + order.id, sig, env.RAZORPAY_KEY_SECRET);
  res.json({
    paid: !!(await Invoice.exists({ _id: String(p), subscription: s })),
  });
});
r.post("/cancel", async (req, res) => {
  const u = req.user;
  if (!u.subscription || u.cancelled) fail(409, "No active renewal.");
  await gateway().subscriptions.cancel(u.subscription, true);
  await u.updateOne({ cancelled: true });
  res.json({ ok: true });
});
export async function webhook(req, res) {
  check(req.body, req.get("x-razorpay-signature"), env.RAZORPAY_WEBHOOK_SECRET);
  const { event, payload, created_at } = JSON.parse(req.body);
  const sub = payload.subscription?.entity,
    p = payload.payment?.entity;
  if (event === "payment.refunded" && p)
    await Invoice.updateOne(
      { _id: p.id },
      { $max: { refunded: p.amount_refunded } },
    );
  if (!sub) return res.sendStatus(200);
  const order = await Order.findById(sub.id);
  if (!order) return res.sendStatus(503);
  await Order.updateOne(
    {
      _id: sub.id,
      $or: [{ eventTime: { $lt: created_at } }, { eventTime: null }],
    },
    { status: sub.status, eventTime: created_at },
  );
  if (event === "subscription.cancelled")
    await User.updateOne(
      { _id: order.user, subscription: sub.id },
      { cancelled: true },
    );
  if (event !== "subscription.charged") return res.sendStatus(200);
  if (
    !sub.current_start ||
    !sub.current_end ||
    p?.status !== "captured" ||
    p.currency !== "INR" ||
    p.amount !== order.plan.price * 100
  )
    fail(400, "Unexpected payment.");
  const end = new Date(sub.current_end * 1000),
    start = new Date(sub.current_start * 1000);
  const invoice = await mongoose.connection.transaction(async (session) => {
    if (await Invoice.exists({ _id: p.id }).session(session)) return;
    const u = await User.findById(order.user).session(session);
    const bill = new Invoice({
      _id: p.id,
      user: u._id,
      subscription: sub.id,
      buyer: u.name,
      email: u.email,
      issuer: env.INVOICE_ISSUER,
      amount: p.amount,
      plan: order.plan.name,
      start,
      end,
      issued: new Date(p.created_at * 1000),
    });
    await bill.save({ session });
    if (!u.paidUntil || u.paidUntil < end) {
      if (u.subscription !== sub.id) u.cancelled = order.status === "cancelled";
      Object.assign(u, {
        subscription: sub.id,
        paidUntil: end,
        plan: order.plan,
        used: 0,
      });
      await u.save({ session });
    }
    return bill;
  });
  if (invoice && env.BREVO_API_KEY)
    sendEmail(
      invoice.email,
      "MyZoneDeals payment received",
      "Your payment of INR " +
        invoice.amount / 100 +
        " was received. Download your invoice from Billing.",
    ).catch(() => console.warn("Receipt email failed"));
  res.sendStatus(200);
}
r.get("/invoice/:id", async (req, res) => {
  const bill = await Invoice.findOne({
    _id: req.params.id,
    ...(req.user.role === "superadmin" ? {} : { user: req.user._id }),
  });
  if (!bill) fail(404, "Invoice not found.");
  const pdf = new PDFDocument({ size: "A4" });
  res.attachment("MZD-" + bill.id + ".pdf");
  pdf.pipe(res);
  const date = (d) =>
    d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" });
  pdf
    .image(logo, { width: 160 })
    .moveDown()
    .fillColor("#182230")
    .fontSize(14)
    .text("Invoice MZD-" + bill.id)
    .fontSize(11)
    .moveDown();
  for (const line of [
    bill.issuer,
    "Issued on " + date(bill.issued),
    "Billed to " + bill.buyer,
    bill.email,
    "Monthly subscription - " + bill.plan,
    date(bill.start) + " to " + date(bill.end),
    "Payment reference " + bill.id,
    "Amount paid INR " + (bill.amount / 100).toFixed(2),
    "Refunds INR " + ((bill.refunded || 0) / 100).toFixed(2),
  ])
    pdf.text(line).moveDown();
  pdf.end();
});
export default r;
