import mongoose from "mongoose";

const dealerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },

    email: { type: String, required: true, unique: true },

    phone: { type: String, unique: true, sparse: true },

    password: { type: String },

    role: {
      type: String,
      enum: ["shop_owner", "individual", "superadmin"],
      default: "shop_owner",
    },
    checkoutUntil: Date,
    suspended: Boolean,
    version: { type: Number, default: 0 },
    attempts: Number,
    sentAt: Date,
    postingMonth: String,
    monthlyPosts: Number,
    publicationVersion: Number,
    trialStart: Date,
    trialEnd: Date,
    used: { type: Number, default: 0 },
    shopCount: Number,
    paidUntil: Date,
    subscription: String,
    plan: Object,
    cancelled: Boolean,
    reminders: [Number],

    isVerified: { type: Boolean, default: false },

    otp: { type: String },
    otpExpiry: { type: Date },

    googleId: { type: String },
    authProvider: { type: String, default: "local", enum: ["local", "google"] },

    profilePicture: { type: String, default: null },
    profilePicturePublicId: { type: String, default: null },
  },
  { timestamps: true },
);

export default mongoose.model("Dealer", dealerSchema);
