import "dotenv/config";
import mongoose from "mongoose";
import { createApp } from "./app.js";
import { seed } from "./src/models/market.js";
await mongoose.connect(process.env.MONGODB_URI);
const app = createApp();
await seed();
app.listen(process.env.PORT || 5000, () =>
  console.log("MyZoneDeals API ready"),
);
