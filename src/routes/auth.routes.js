import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import {
  register,
  consume,
  resend,
  login,
  googleLogin,
} from "../controllers/auth.controller.js";
import { protect, current, safe } from "../middleware/auth.middleware.js";
const r = Router();
r.get("/me", async (req, res) => {
  const u = await current(req);
  res.json({ user: u ? safe(u) : null });
});
r.get("/profile", protect, (req, res) => res.json({ user: safe(req.user) }));
r.post(
  "/logout-all",
  protect,
  async (req, res, next) => {
    await req.user.updateOne({ $inc: { version: 1 } });
    next();
  },
  logout,
);
r.post("/logout", logout);
function logout(req, res, next) {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie("mzd.sid", { path: "/" });
    res.json({ ok: true });
  });
}
r.use(
  rateLimit({
    windowMs: 900000,
    limit: 25,
    message: { message: "Too many attempts. Try again in 15 minutes." },
  }),
);
r.post("/register", register);
r.post("/login", login);
r.post("/google", googleLogin);
r.post("/verify-otp", consume("verification"));
r.post("/resend-otp", resend("verification"));
r.post("/forgot-password", resend("reset"));
r.post("/reset-password", consume("reset"));
export default r;
