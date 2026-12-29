import "dotenv/config";
import mongoose from "mongoose";
import cron from "node-cron";
import { createApp } from "./app.js";
import { seed } from "./src/models/market.js";
import User from "./src/models/Dealer.model.js";
import { sendEmail } from "./src/utils/sendEmail.js";
await mongoose.connect(process.env.MONGODB_URI);
const app = createApp();
await seed();
cron.schedule("0 * * * *", async () => {
  for (const days of [7, 3, 1]) {
    const due = new Date(Date.now() + days * 86400000);
    for await (const u of User.find({
      suspended: { $ne: true },
      paidUntil: null,
      trialEnd: { $gt: new Date(+due - 86400000), $lte: due },
      reminders: { $ne: days },
    })) {
      try {
        await sendEmail(
          u.email,
          "MyZoneDeals trial reminder",
          "Your trial ends on " +
            u.trialEnd.toDateString() +
            ". Choose a monthly plan in Billing to keep publishing.",
        );
        await u.updateOne({ $addToSet: { reminders: days } });
      } catch {
        console.warn("Trial reminder unavailable");
      }
    }
  }
});
app.listen(process.env.PORT || 5000, () =>
  console.log("MyZoneDeals API ready"),
);
