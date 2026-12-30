import verificationEmail from "../templates/verifyEmailTemplate.js";
import bcrypt from "bcryptjs";
import { randomInt, createHmac } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { verify } from "otplib";
import Dealer from "../models/Dealer.model.js";
import { sendEmail } from "../utils/sendEmail.js";
import { fail, safe } from "../middleware/auth.middleware.js";

const emailOf = (b) => {
  const e = String(b.email || "")
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 254)
    fail(400, "Enter a valid email address.");
  return e;
};
function roleOf(b) {
  if (!["individual", "shop_owner"].includes(b.role))
    fail(400, "Choose an account type on the signup page.");
  return b.role;
}
async function password(p) {
  if (typeof p !== "string" || p.length < 10 || Buffer.byteLength(p) > 72)
    fail(400, "Use at least 10 characters and at most 72 bytes.");
  return bcrypt.hash(p, 12);
}
async function start(req, res, u) {
  if (u.suspended) fail(403, "This account is suspended.");
  const admin = u.role === "superadmin";
  if (admin) {
    const secret = process.env.ADMIN_TOTP_SECRET;
    if (
      !secret ||
      !/^\d{6}$/.test(req.body.code) ||
      !(await verify({ secret, token: String(req.body.code) })).valid
    )
      fail(403, "Enter your authenticator code.");
  }
  await new Promise((ok, no) =>
    req.session.regenerate((e) => (e ? no(e) : ok())),
  );
  const ttl = admin
    ? 8 * 3600000
    : (req.body.remember === true ? 30 : 7) * 86400000;
  Object.assign(req.session, {
    uid: u.id,
    version: u.version || 0,
    role: u.role,
    until: Date.now() + ttl,
  });
  req.session.cookie.maxAge = admin ? 1800000 : ttl;
  await new Promise((ok, no) => req.session.save((e) => (e ? no(e) : ok())));
  res.json({ user: safe(u) });
}
const digest = (e, p, c) =>
  createHmac("sha256", process.env.SESSION_SECRET || process.env.SECRET)
    .update([e, p, c].join("|"))
    .digest("hex");
async function issue(u, p) {
  if (!u) return;
  const code = String(randomInt(100000, 1000000));
  const otp = digest(u.email, p, code);
  const changed = await Dealer.updateOne(
    {
      _id: u._id,
      $or: [
        { sentAt: null },
        { sentAt: { $lte: new Date(Date.now() - 45000) } },
      ],
    },
    {
      $set: {
        otp,
        otpExpiry: new Date(Date.now() + 300000),
        attempts: 0,
        sentAt: new Date(),
      },
    },
  );
  if (!changed.modifiedCount) return false;
  const { subject, html, text } = verificationEmail(code, p, u.name);
  try {
    await sendEmail(u.email, subject, html, text);
  } catch (error) {
    // A failed delivery must not block a retry or clear a newer code.
    await Dealer.updateOne(
      { _id: u._id, otp },
      { $unset: { otp: 1, otpExpiry: 1, sentAt: 1, attempts: 1 } },
    );
    throw error;
  }
  return true;
}
async function verifyByEmail(u, res) {
  const sent = await issue(u, "verification");
  return res.json({ verify: u.email, recentCode: !sent });
}
export async function register(req, res) {
  const b = req.body,
    email = emailOf(b),
    name = String(b.name || "").trim();
  if (!name || name.length > 80) fail(400, "Enter your full name.");
  const u = await Dealer.create({
    email,
    name,
    role: roleOf(b),
    password: await password(b.password),
  });
  await issue(u, "verification");
  res.status(201).json({ email });
}
export const resend = (p) => async (req, res) => {
  const email = emailOf(req.body);
  await issue(await Dealer.findOne({ email, isVerified: p === "reset" }), p);
  res.json({ email });
};
export const consume = (p) => async (req, res) => {
  const email = emailOf(req.body),
    reset = p === "reset";
  const filter = {
    email,
    isVerified: reset,
    otpExpiry: { $gt: new Date() },
    attempts: { $lt: 5 },
  };
  const u = await Dealer.findOneAndUpdate(filter, { $inc: { attempts: 1 } });
  if (!u || u.otp !== digest(email, p, req.body.otp))
    fail(400, "Invalid or expired code. Request a new one.");
  const change = {
    $unset: { otp: 1, otpExpiry: 1, sentAt: 1 },
    $set: { isVerified: true },
  };
  if (reset) {
    change.$set.password = await password(req.body.password);
    change.$inc = { version: 1 };
  }
  const account = await Dealer.findOneAndUpdate(
    { _id: u._id, otp: u.otp, otpExpiry: { $gt: new Date() } },
    change,
    { returnDocument: "after" },
  );
  if (!account) fail(400, "Request a new code.");
  if (reset) return res.json({ ok: true });
  return start(req, res, account);
};
export async function login(req, res) {
  const u = await Dealer.findOne({ email: emailOf(req.body) });
  if (
    !u?.password ||
    typeof req.body.password !== "string" ||
    !(await bcrypt.compare(req.body.password, u.password))
  )
    fail(401, "Incorrect email or password.");
  if (!u.isVerified) return verifyByEmail(u, res);
  await start(req, res, u);
}
export async function googleLogin(req, res) {
  const audience = process.env.GOOGLE_CLIENT_ID;
  if (!audience) fail(503, "Google sign-in is unavailable.");
  const t = await new OAuth2Client(audience)
    .verifyIdToken({ idToken: req.body.credential, audience })
    .catch(() => null);
  const profile = t?.getPayload();
  if (
    profile?.email_verified !== true ||
    typeof profile.sub !== "string" ||
    !profile.sub
  )
    fail(401, "Google verification failed. Choose your Google account again.");
  const email = emailOf(profile);
  // Google controls Gmail and verified Workspace addresses. Third-party
  // addresses still need a separate check of current mailbox ownership.
  const googleControlsEmail = email.endsWith("@gmail.com") || !!profile.hd;
  let u = await Dealer.findOne({ email });
  if (u?.suspended) fail(403, "This account is suspended.");
  if (u?.role === "superadmin")
    fail(403, "Use your administrator password and authenticator code.");
  if (u?.googleId && u.googleId !== profile.sub)
    fail(
      403,
      "This account is linked to a different Google identity. Use your original sign-in method.",
    );
  if (!u?.googleId && (await Dealer.exists({ googleId: profile.sub })))
    fail(403, "This Google identity is already linked to another account.");
  if (u && !u.googleId && !googleControlsEmail)
    fail(
      403,
      "Please use email and password for this account. Google cannot confirm current ownership of this mailbox.",
    );
  if (u && !u.isVerified && !googleControlsEmail) return verifyByEmail(u, res);
  if (u && (!u.googleId || !u.isVerified)) {
    // Keep verified credentials. A password set before mailbox verification
    // may have been chosen by someone other than the Google account owner.
    u = await Dealer.findOneAndUpdate(
      {
        _id: u._id,
        email,
        password: u.password ?? null,
        isVerified: u.isVerified,
        role: { $in: ["individual", "shop_owner"] },
        suspended: { $ne: true },
        googleId: u.googleId || { $in: [null, ""] },
      },
      u.isVerified
        ? { $set: { googleId: profile.sub } }
        : {
            $set: {
              googleId: profile.sub,
              isVerified: true,
              authProvider: "google",
            },
            $inc: { version: 1 },
            $unset: {
              password: 1,
              otp: 1,
              otpExpiry: 1,
              sentAt: 1,
              attempts: 1,
            },
          },
      { returnDocument: "after" },
    );
    if (!u) fail(409, "Account details changed. Sign in again.");
  }
  if (!u)
    u = await Dealer.create({
      email,
      name: profile.name || email,
      role: roleOf(req.body),
      googleId: profile.sub,
      isVerified: googleControlsEmail,
      authProvider: "google",
    });
  if (!u.isVerified) return verifyByEmail(u, res);
  await start(req, res, u);
}
