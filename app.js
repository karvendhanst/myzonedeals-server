import express from "express";
import session from "express-session";
import { MongoStore } from "connect-mongo";
import mongoose from "mongoose";
import cors from "cors";
import auth from "./src/routes/auth.routes.js";
import market from "./src/routes/market.js";
import billing, { webhook } from "./src/routes/billing.js";
export function createApp() {
  const app = express(),
    prod = process.env.NODE_ENV === "production";
  const origins = (process.env.ORIGIN || "")
    .split(",")
    .map((x) => x.trim().replace(/\/$/, ""))
    .filter(Boolean);
  if (!prod)
    origins.push(
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      "http://localhost:3000",
    );
  const secret = process.env.SESSION_SECRET || process.env.SECRET;
  if (!secret || secret.length < 32 || !origins.length)
    throw Error("Configure SESSION_SECRET and ORIGIN");
  if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);
  app.disable("x-powered-by");
  const prefixes = ["/myzonedeals/v1", "/api"];
  const paths = (route) => prefixes.map((prefix) => prefix + route);
  app.get(paths("/health"), (req, res) => res.json({ ok: true }));
  app.post(
    paths("/razorpay/webhook"),
    express.raw({ type: "application/json" }),
    webhook,
  );
  app.use(cors({ origin: origins, credentials: true }));
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      (!origins.includes(req.get("origin")) || req.get("x-mzd") !== "1")
    )
      return res.status(403).json({ message: "Untrusted request." });
    next();
  });
  app.use(
    express.json({ limit: "64kb" }),
    session({
      secret,
      name: "mzd.sid",
      resave: false,
      saveUninitialized: false,
      rolling: true,
      store: MongoStore.create({ client: mongoose.connection.getClient() }),
      cookie: {
        secure: prod,
        httpOnly: true,
        sameSite: prod && process.env.CROSS_SITE === "1" ? "none" : "lax",
        maxAge: 604800000,
      },
    }),
  );
  app.use(paths("/auth"), auth);
  app.use(paths("/billing"), billing);
  app.use(prefixes, market);
  app.use((req, res) => res.status(404).json({ message: "Not found." }));
  app.use((e, req, res, next) => {
    if (res.headersSent) return next(e);
    if (e.code === 11000)
      return res
        .status(409)
        .json({ message: "Account or record already exists. Try signing in." });
    if (["ValidationError", "CastError", "MulterError"].includes(e.name))
      return res
        .status(400)
        .json({ message: "Check the fields, dates and image sizes." });
    if (!e.publicMessage) console.error(e.name, e.code || e.statusCode);
    res.status(e.status || 500).json({
      message: e.publicMessage || "Unable to complete request. Please retry.",
    });
  });
  return app;
}
