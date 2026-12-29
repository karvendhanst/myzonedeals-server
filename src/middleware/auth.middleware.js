import Dealer from "../models/Dealer.model.js";
export const fail = (status, message) => {
  throw Object.assign(new Error(message), { status, publicMessage: message });
};
export const safe = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  phone: u.phone,
});
export async function current(req) {
  const s = req.session;
  if (!s?.uid || s.until <= Date.now()) return null;
  const u = await Dealer.findOne({
    _id: s.uid,
    isVerified: true,
    suspended: { $ne: true },
  });
  if (!u || (u.version || 0) !== s.version || u.role !== s.role) return null;
  return u;
}
export async function protect(req, res, next) {
  req.user = await current(req);
  if (!req.user) fail(401, "Please sign in again.");
  next();
}
export const only = (role) => (req, res, next) => {
  if (req.user.role !== role) fail(403, "Access denied.");
  next();
};
