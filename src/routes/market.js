import { Router } from "express";
import mongoose from "mongoose";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { protect, only, fail } from "../middleware/auth.middleware.js";
import User from "../models/Dealer.model.js";
import Shop from "../models/Shop.model.js";
import Deal from "../models/Deal.model.js";
import {
  Listing,
  Plan,
  Category,
  Invoice,
  Audit,
  Ticket,
  allowance,
  freeIds,
  hasCapacity,
  monthlyUsage,
  catalog,
} from "../models/market.js";
import places from "country-state-city";
import {
  uploadToCloudinary,
  deleteFromCloudinary,
} from "../config/cloudinary.js";
const r = Router();
export function listingDates(body) {
  const parse = (value, time) => {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/.test(value)
    )
      return new Date(NaN);
    const day = value.slice(0, 10);
    const calendar = new Date(day);
    if (
      !Number.isFinite(+calendar) ||
      calendar.toISOString().slice(0, 10) !== day
    )
      return new Date(NaN);
    return new Date(value === day ? day + time + "+05:30" : value);
  };
  const start = parse(body.start, "T00:00:00");
  const end = parse(body.end, "T23:59:59.999");
  if (!(end > start && end > Date.now()))
    fail(400, "Choose a start and end date in order, ending today or later.");
  return { start, end };
}

async function checkCapacity(p, u, limit, session, now) {
  const start = new Date(Math.max(+now, +p.start));
  const intervals = await Listing.find({
    owner: u._id,
    _id: { $ne: p._id },
    status: "live",
    start: { $lt: p.end },
    end: { $gt: start },
  })
    .select("start end")
    .session(session)
    .lean();
  if (u.role === "shop_owner") {
    const shops = await Shop.find({ dealerId: u._id })
      .session(session)
      .distinct("_id");
    const deals = await Deal.find({
      shopId: { $in: shops },
      isDeleted: false,
      isActive: true,
      validFrom: { $lt: p.end },
      validTill: { $gt: start },
    })
      .select("validFrom validTill")
      .session(session)
      .lean();
    for (const d of deals)
      intervals.push({ start: d.validFrom, end: d.validTill });
  }
  if (!hasCapacity(intervals, start, p.end, limit))
    fail(
      409,
      "These dates exceed your active post limit. Archive a post or choose other dates.",
    );
}
const images = multer({
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
  fileFilter: (req, f, cb) =>
    /^image\/(png|webp|jpeg)$/.test(f.mimetype)
      ? cb(null, true)
      : cb(new multer.MulterError("LIMIT_UNEXPECTED_FILE", f.fieldname)),
});
const upload = images.array("images");
const point = (b) => {
  const x = Number(b.lng),
    y = Number(b.lat);
  if (
    b.lng === "" ||
    b.lat === "" ||
    !(Math.abs(x) <= 180 && Math.abs(y) <= 90)
  )
    fail(400, "Select a valid location.");
  return { type: "Point", coordinates: [x, y] };
};
r.get(["/marketplace/catalog", "/catalog"], async (req, res) =>
  res.json(await catalog()),
);
r.post(["/account/profile", "/profile"], protect, async (req, res) => {
  const name = String(req.body.name || "").trim(),
    phone = String(req.body.phone || "").trim();
  if (!name || name.length > 80 || (phone && !/^\d{10}$/.test(phone)))
    fail(400, "Check your name and phone number.");
  await req.user.updateOne(
    phone ? { name, phone } : { $set: { name }, $unset: { phone: 1 } },
  );
  res.json({ ok: true });
});
r.get(["/publisher/dashboard", "/workspace"], protect, async (req, res) => {
  const u = req.user;
  if (u.role === "superadmin") fail(403, "Use the admin dashboard.");
  const shops = await Shop.find({ dealerId: u._id });
  res.json({
    shops,
    legacy: await Deal.find({
      shopId: { $in: shops.map((s) => s._id) },
      isDeleted: false,
    }),
    posts: await Listing.find({ owner: u._id }).sort("-createdAt"),
    access: await allowance(u),
    invoices: await Invoice.find({ user: u._id }).sort("-issued"),
  });
});
// Only send the options for the current address level to the browser.
r.get("/shop-locations", protect, only("shop_owner"), (req, res) => {
  const { country, state } = req.query;
  const { Country, State, City } = places;
  if (!country)
    return res.json(
      Country.getAllCountries().map(({ isoCode, name }) => ({
        code: isoCode,
        name,
      })),
    );
  if (typeof country !== "string" || !Country.getCountryByCode(country))
    fail(400, "Unknown country.");
  if (!state)
    return res.json(
      State.getStatesOfCountry(country).map(({ isoCode, name }) => ({
        code: isoCode,
        name,
      })),
    );
  if (
    typeof state !== "string" ||
    !State.getStateByCodeAndCountry(state, country)
  )
    fail(400, "Unknown state.");
  const cities = City.getCitiesOfState(country, state);
  return res.json(
    [...new Set(cities.map((c) => c.name))].sort((a, b) => a.localeCompare(b)),
  );
});
function shopArea(shop) {
  return [shop.name, shop.address.street, shop.address.city].join(", ");
}
r.post(
  ["/shops", "/shops/:id/edit"],
  protect,
  only("shop_owner"),
  images.single("shopImage"),
  async (req, res) => {
    const b = req.body;
    const editing = !!req.params.id;
    const shop = editing
      ? await Shop.findOne({ _id: req.params.id, dealerId: req.user._id })
      : new Shop({ dealerId: req.user._id, status: "pending" });
    if (!shop) fail(404, "Shop unavailable.");
    const previousImage = shop.shopImagePublicId;
    shop.set({
      name: b.name,
      category: b.category,
      address: {
        street: b.street,
        country: b.country || "India",
        state: b.state,
        city: b.city,
        pincode: b.pincode,
      },
      location: point(b),
    });
    await shop.validate();
    if (shopArea(shop).length > 180)
      fail(
        400,
        "Shop name, street and city together must fit in 180 characters including separators.",
      );
    async function checkSlots(u, session) {
      const { plan } = await allowance(u, session);
      const count = await Shop.countDocuments({
        dealerId: u._id,
        status: { $ne: "rejected" },
      }).session(session);
      if (count >= plan.shops)
        fail(409, "Your shop registration limit has been reached.");
    }
    if (req.file) {
      if (!editing) await checkSlots(req.user, null);
      const image = await uploadToCloudinary(req.file.buffer, {
        resource_type: "image",
        allowed_formats: ["jpg", "jpeg", "png", "webp"],
        folder: "mzd/shops",
      });
      shop.shopImage = image.secure_url;
      shop.shopImagePublicId = image.public_id;
    }
    try {
      await mongoose.connection.transaction(async (session) => {
        if (editing) {
          const result = await Shop.updateOne(
            {
              _id: shop._id,
              dealerId: req.user._id,
              updatedAt: shop.updatedAt,
            },
            {
              $set: {
                name: shop.name,
                category: shop.category,
                address: shop.address,
                location: shop.location,
                ...(req.file && {
                  shopImage: shop.shopImage,
                  shopImagePublicId: shop.shopImagePublicId,
                }),
              },
            },
            { session },
          );
          if (!result.matchedCount)
            fail(409, "Shop changed. Refresh the dashboard and try again.");
          await Listing.updateMany(
            { shop: shop._id, owner: req.user._id },
            { $set: { area: shopArea(shop), location: shop.location } },
            { session, runValidators: true },
          );
          return;
        }
        const u = await User.findById(req.user.id).session(session);
        await checkSlots(u, session);
        u.shopCount = (u.shopCount || 0) + 1;
        await u.save({ session });
        await shop.save({ session });
      });
    } catch (error) {
      if (
        req.file &&
        shop.shopImagePublicId &&
        !error.hasErrorLabel?.("UnknownTransactionCommitResult")
      )
        await deleteFromCloudinary(shop.shopImagePublicId).catch(() => {});
      throw error;
    }
    if (req.file && previousImage && previousImage !== shop.shopImagePublicId)
      await deleteFromCloudinary(previousImage).catch(() => {});
    res.json({ ok: true });
  },
);
const publisher = (req, res, next) => {
  if (!["shop_owner", "individual"].includes(req.user.role))
    fail(403, "Publisher account required.");
  next();
};
r.post(
  ["/publisher/listings", "/posts"],
  protect,
  publisher,
  upload,
  async (req, res) => {
    const b = req.body,
      u = req.user,
      { plan } = await allowance(u);
    const shop =
      u.role === "shop_owner"
        ? await Shop.findOne({ _id: b.shop, dealerId: u._id, isVerified: true })
        : null;
    if (u.role === "shop_owner" && !shop) fail(403, "Select an approved shop.");
    if (
      !shop &&
      !(await Category.exists({ name: String(b.category), enabled: true }))
    )
      fail(400, "Choose an available category.");
    if ((req.files || []).length > plan.images)
      fail(400, "Image limit exceeded.");
    const { start, end } = listingDates(b);
    if (!/^\d{10}$/.test(b.contact))
      fail(400, "Enter a ten digit contact number.");
    const p = new Listing({
      owner: u._id,
      shop: shop?._id,
      category: shop ? "Offers" : b.category,
      title: b.title,
      description: b.description,
      area: shop ? shopArea(shop) : b.area,
      location: shop?.location || point(b),
      price: b.price || undefined,
      original: b.original || undefined,
      kind: b.kind,
      details: b.details,
      contact: b.contact,
      start,
      end,
    });
    await p.validate();
    p.images = await Promise.all(
      (req.files || []).map(
        async (f) =>
          (
            await uploadToCloudinary(f.buffer, {
              resource_type: "image",
              allowed_formats: ["jpg", "jpeg", "png", "webp"],
              folder: "mzd/listings",
            })
          ).secure_url,
      ),
    );
    await p.save();
    res.json(p);
  },
);
async function publish(id, actor, admin) {
  await mongoose.connection.transaction(async (session) => {
    const p = await Listing.findOne({
      _id: id,
      ...(admin
        ? { status: "pending" }
        : {
            owner: actor._id,
            status: { $in: ["draft", "rejected", "archived"] },
          }),
    }).session(session);
    if (!p) fail(409, "This listing is unavailable or already processed.");
    const u = await User.findById(p.owner).session(session);
    if (!u || u.suspended) fail(403, "Account unavailable.");
    const now = new Date();
    const { plan, used, month } = await allowance(u, session, now);
    if (used >= plan.posts)
      fail(
        409,
        "Monthly post limit reached. Your allowance resets on the first of next month (IST).",
      );
    if (p.images.length > plan.images)
      fail(409, "This post exceeds the image limit of " + plan.images + ".");
    if (p.end <= new Date())
      fail(409, "Update the expiry date before publishing.");
    if (
      p.shop &&
      !(await Shop.exists({
        _id: p.shop,
        dealerId: u._id,
        isVerified: true,
      }).session(session))
    )
      fail(409, "Shop approval required.");
    if (
      !p.shop &&
      !(await Category.exists({ name: p.category, enabled: true }).session(
        session,
      ))
    )
      fail(409, "Category disabled.");
    await checkCapacity(p, u, plan.posts, session, now);
    if (!admin && !u.trialStart && !u.postingMonth) {
      p.status = "pending";
    } else {
      // A shared owner write serializes concurrent approvals and schedule edits.
      await User.updateOne(
        { _id: u._id },
        {
          $set: { postingMonth: month, monthlyPosts: used + 1 },
          $inc: { publicationVersion: 1 },
        },
        { session },
      );
      p.status = "live";
    }
    p.reason = undefined;
    await p.save({ session });
  });
}
r.post(
  ["/publisher/listings/:id/:action", "/posts/:id/:action"],
  protect,
  publisher,
  async (req, res) => {
    const { id, action } = req.params;
    if (action === "publish") await publish(id, req.user, false);
    else
      await mongoose.connection.transaction(async (session) => {
        const p = await Listing.findOne({
          _id: id,
          owner: req.user._id,
        }).session(session);
        if (!p) fail(404, "Listing unavailable.");
        if (action === "archive") p.status = "archived";
        else if (action === "edit") {
          if (!p.shop) {
            if (req.body.area !== undefined)
              p.area = String(req.body.area).trim();
            if (req.body.lat !== undefined || req.body.lng !== undefined)
              p.location = point(req.body);
          }
          p.title = req.body.title;
          p.description = req.body.description;
          p.price = req.body.price || undefined;
          if (p.shop && req.body.original !== undefined)
            p.original = req.body.original === "" ? undefined : req.body.original;
          const now = new Date();
          const published = p.status === "live" && p.end > now;
          if (req.body.start !== undefined || req.body.end !== undefined) {
            const { start, end } = listingDates(req.body);
            if (published && (+p.start !== +start || +p.end !== +end)) {
              const { plan } = await allowance(req.user, session);
              await checkCapacity(
                { _id: p._id, start, end },
                req.user,
                plan.posts,
                session,
                now,
              );
              await User.updateOne(
                { _id: req.user._id },
                { $inc: { publicationVersion: 1 } },
                { session },
              );
            }
            p.start = start;
            p.end = end;
          }
          if (!published) p.status = "draft";
        } else fail(400, "Invalid action.");
        await p.save({ session });
      });
    res.json({ ok: true });
  },
);
r.post(
  ["/deals/:id/archive", "/legacy/:id/archive"],
  protect,
  only("shop_owner"),
  async (req, res) => {
    const shops = await Shop.find({ dealerId: req.user._id }).distinct("_id");
    await Deal.updateOne(
      { _id: req.params.id, shopId: { $in: shops } },
      { isActive: false, isDeleted: true },
    );
    res.json({ ok: true });
  },
);
const live = () => ({
  status: "live",
  start: { $lte: new Date() },
  end: { $gt: new Date() },
});
const legacy = () => ({
  isDeleted: false,
  isActive: true,
  validFrom: { $lte: new Date() },
  validTill: { $gt: new Date() },
});
const fields =
  "title area price original category kind images location shop end";
const fromDeal = (d) => ({
  _id: d._id,
  shop: d.shopId._id,
  title: d.title,
  description: d.description,
  kind: d.dealType,
  original: d.price,
  price: d.dealPrice,
  end: d.validTill,
  images: d.images.map((i) => i.url),
  category: "Offers",
  area: d.shopId.name + ", " + d.shopId.address.city,
  location: d.shopId.location,
});
r.get(["/listings/map", "/explore"], async (req, res) => {
  const {
    q = "",
    category,
    west,
    south,
    east,
    north,
    page = 0,
    zoom: requestedZoom,
  } = req.query;
  // Older clients serialized missing idle-event data as the string "undefined".
  const zoom =
    requestedZoom == null ||
    requestedZoom === "undefined" ||
    requestedZoom === ""
      ? 14
      : requestedZoom;
  const coordinates = [west, south, east, north];
  const filter = live(),
    old = legacy();
  if (
    (typeof zoom !== "number" && typeof zoom !== "string") ||
    !Number.isFinite(+zoom)
  )
    fail(400, "Invalid map zoom.");
  if (!Number.isInteger(+page) || +page < 0) fail(400, "Invalid page.");
  if (
    coordinates.some((v) => v !== undefined) &&
    (!coordinates.every(
      (v) => typeof v === "string" && v.trim() !== "" && Number.isFinite(+v),
    ) ||
      Math.abs(+west) > 180 ||
      Math.abs(+east) > 180 ||
      +south < -90 ||
      +north > 90 ||
      +south > +north)
  )
    fail(400, "Invalid map bounds.");
  const pattern = new RegExp(
    String(q)
      .slice(0, 64)
      .replace(/[^\p{L}\p{N} ]/gu, " "),
    "i",
  );
  if (q) {
    const shops = await Shop.find({
      $or: [{ name: pattern }, { "address.city": pattern }],
    }).distinct("_id");
    filter.$or = ["title", "area", "description"].map((k) => ({
      [k]: pattern,
    }));
    filter.$or.push({ shop: { $in: shops } });
    old.$or = [{ title: pattern }, { shopId: { $in: shops } }];
  }
  if (category) filter.category = String(category);
  const geo =
    west == null
      ? null
      : {
          $geoWithin: {
            $box: [
              [+west, +south],
              [+east, +north],
            ],
          },
        };
  if (geo) {
    filter.location = geo;
    old.shopId = { $in: await Shop.find({ location: geo }).distinct("_id") };
  }
  const offset = Math.min(10000, Math.max(0, Number(page) || 0)) * 40;
  const size = 360 / 2 ** (Math.min(21, Math.max(1, +zoom)) + 3);
  if (req.query.cell) {
    const coords = String(req.query.cell).split(",").map(Number);
    if (coords.length !== 2 || !coords.every(Number.isFinite))
      fail(400, "Invalid map cell.");
    const cell = {
      $geoWithin: {
        $box: [
          coords.map((v) => v * size),
          coords.map((v) => (v + 1) * size - 1e-10),
        ],
      },
    };
    filter.location = cell;
    old.shopId = { $in: await Shop.find({ location: cell }).distinct("_id") };
  }
  const grid = !req.query.cell
    ? [
        {
          $group: {
            _id: {
              $map: {
                input: "$location.coordinates",
                as: "v",
                in: { $floor: { $divide: ["$$v", size] } },
              },
            },
            n: { $sum: 1 },
            pos: { $first: "$location.coordinates" },
            id: { $first: "$_id" },
            title: { $first: "$title" },
            category: { $first: "$category" },
          },
        },
        { $limit: 600 },
      ]
    : [];
  const include = !category || category === "Offers";
  const [posts, deals, count, total, pins, oldPins] = await Promise.all([
    Listing.find(filter)
      .select(fields)
      .sort("-createdAt -_id")
      .skip(offset)
      .limit(40)
      .lean(),
    include
      ? Deal.find(old)
          .sort("-createdAt -_id")
          .skip(offset)
          .limit(40)
          .populate("shopId")
          .lean()
      : [],
    Listing.countDocuments(filter),
    include ? Deal.countDocuments(old) : 0,
    grid.length ? Listing.aggregate([{ $match: filter }, ...grid]) : [],
    grid.length && include
      ? Deal.aggregate([
          { $match: old },
          {
            $lookup: {
              from: "shops",
              localField: "shopId",
              foreignField: "_id",
              as: "s",
            },
          },
          { $unwind: "$s" },
          { $set: { location: "$s.location", category: "Offers" } },
          ...grid,
        ])
      : [],
  ]);
  res.json({
    items: [...posts, ...deals.filter((d) => d.shopId).map(fromDeal)].map(
      (p) => ({ ...p, images: p.images.slice(0, 1), description: undefined }),
    ),
    count: count + total,
    more: Math.max(count, total) > offset + 40,
    pins: [...pins, ...oldPins],
  });
});
r.get(["/listings/:id", "/items/:id"], async (req, res) => {
  const p = await Listing.findOneAndUpdate(
    { _id: req.params.id, ...live() },
    { $inc: { views: 1 } },
  ).select(fields + " description details contact");
  if (p) return res.json(p);
  const d = await Deal.findOne({ _id: req.params.id, ...legacy() }).populate(
    "shopId",
  );
  if (!d?.shopId) fail(404, "This listing is no longer available.");
  res.json(fromDeal(d));
});
r.post(
  ["/listings/:id/:action", "/items/:id/:action"],
  rateLimit({ limit: 30, windowMs: 60000 }),
  async (req, res) => {
    if (!["report", "contact"].includes(req.params.action))
      fail(404, "Unknown listing action.");
    const key = req.params.action === "report" ? "reports" : "contacts";
    const result = await Listing.updateOne(
      { _id: req.params.id, ...live() },
      { $inc: { [key]: 1 } },
    );
    if (!result.matchedCount && key === "reports")
      await Deal.updateOne({ _id: req.params.id }, { $inc: { reports: 1 } });
    res.json({ ok: true });
  },
);
r.post(
  ["/support/requests", "/support"],
  rateLimit({
    limit: 5,
    windowMs: 900000,
    message: { message: "Please wait before submitting another request." },
  }),
  async (req, res) => {
    const { email, subject, message } = req.body;
    if (
      typeof email !== "string" ||
      !/^\S+@\S+\.\S+$/.test(email) ||
      typeof message !== "string" ||
      message.trim().length < 10
    )
      fail(400, "Enter a valid email and at least 10 characters.");
    const ticket = await Ticket.create({ email, message, subject });
    res.status(201).json({ reference: ticket.id });
  },
);
r.use("/admin", protect, only("superadmin"));
r.get("/admin", async (req, res) =>
  res.json({
    users: (
      await User.find()
        .select("name email role suspended postingMonth monthlyPosts")
        .sort("-createdAt")
        .lean()
    ).map((u) => ({ ...u, used: monthlyUsage(u).used })),
    shops: await Shop.find().sort("-createdAt"),
    posts: await Listing.find().sort("-createdAt"),
    legacy: await Deal.find({ isDeleted: false }),
    categories: await Category.find(),
    tickets: await Ticket.find().sort({ closed: 1, createdAt: -1 }),
    logs: await Audit.find().sort("-date").limit(100),
  }),
);
r.post("/admin/:type/:id", async (req, res) => {
  const { type, id } = req.params,
    b = req.body;
  if (type === "ticket")
    await Ticket.updateOne({ _id: id }, { closed: b.closed === true });
  else if (type === "approve") await publish(id, req.user, true);
  else if (type === "reject")
    await Listing.updateOne(
      { _id: id },
      { status: "rejected", reason: String(b.reason || "Review required") },
    );
  else if (type === "legacy")
    await Deal.updateOne({ _id: id }, { isActive: false, isDeleted: true });
  else if (type === "shop") {
    const approved = b.approve === true;
    await mongoose.connection.transaction(async (session) => {
      const shop = await Shop.findById(id).session(session);
      if (!shop) fail(404, "Shop unavailable.");
      if (approved && !shop.isVerified) {
        // A rejected shop may have been replaced before reconsideration.
        const owner = await User.findById(shop.dealerId).session(session);
        if (!owner || owner.role !== "shop_owner")
          fail(409, "Shop owner unavailable.");
        const { plan } = await allowance(owner, session);
        const occupied = await Shop.countDocuments({
          dealerId: owner._id,
          _id: { $ne: shop._id },
          status: { $ne: "rejected" },
        }).session(session);
        if (occupied >= plan.shops)
          fail(409, "This owner has reached the shop limit.");
        await User.updateOne(
          { _id: owner._id },
          { $inc: { publicationVersion: 1 } },
          { session },
        );
      }
      await Shop.updateOne(
        { _id: id },
        { isVerified: approved, status: approved ? "approved" : "rejected" },
        { session },
      );
    });
  } else if (type === "user")
    await mongoose.connection.transaction(async (session) => {
      await User.updateOne(
        { _id: id, role: { $ne: "superadmin" } },
        { $set: { suspended: !!b.suspend }, $inc: { version: 1 } },
        { session },
      );
      if (b.suspend) {
        await Listing.updateMany(
          { owner: id, status: "live" },
          { status: "archived" },
          { session },
        );
        await Deal.updateMany(
          {
            shopId: {
              $in: await Shop.find({ dealerId: id })
                .session(session)
                .distinct("_id"),
            },
          },
          { isActive: false },
          { session },
        );
      }
    });
  else if (type === "category")
    await Category.updateOne(
      { name: String(b.name).trim() },
      { enabled: !!b.enabled },
      { upsert: true },
    );
  else if (type === "plan") {
    if (!freeIds.includes(id)) fail(400, "Unknown posting limits.");
    const plan = await Plan.findById(id);
    if (+b.images > 10) fail(400, "Choose up to 10 images per post.");
    for (const k of [
      "posts",
      "images",
      ...(plan.role === "shop_owner" ? ["shops"] : []),
    ]) {
      if (!Number.isSafeInteger(+b[k]) || +b[k] < 1)
        fail(400, "Use positive whole numbers.");
      plan[k] = +b[k];
    }
    await plan.save();
  } else fail(400, "Unknown operation.");
  await Audit.create({
    actor: req.user._id,
    action: type + " " + id,
    date: new Date(),
  });
  res.json({ ok: true });
});
export default r;
