import "dotenv/config";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import User from "./src/models/Dealer.model.js";
const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_TOTP_SECRET, MONGODB_URI } =
  process.env;
if (!ADMIN_EMAIL || !ADMIN_TOTP_SECRET || !(ADMIN_PASSWORD?.length >= 14))
  throw Error("Configure private admin credentials and authenticator secret.");
await mongoose.connect(MONGODB_URI);
try {
  if (await User.exists({ role: "superadmin" }))
    throw Error("Owner already registered");
  await User.create({
    name: "Owner",
    email: ADMIN_EMAIL.trim().toLowerCase(),
    password: await bcrypt.hash(ADMIN_PASSWORD, 12),
    role: "superadmin",
    isVerified: true,
  });
} finally {
  await mongoose.disconnect();
}
