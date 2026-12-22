import { Router } from "express";
import { asyncHandler } from "../lib/errors.js";
import { scanRateLimit } from "../middleware/rateLimits.js";
import { getAuthUserId, requireAuth } from "../middleware/requireAuth.js";
import { calendarQuerySchema } from "./dates.schemas.js";
import * as datesService from "./dates.service.js";

export const datesRouter = Router();

datesRouter.use(requireAuth);

datesRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.status(200).json(await datesService.getKeyDates(getAuthUserId(req)));
  }),
);

datesRouter.post(
  "/scan",
  scanRateLimit,
  asyncHandler(async (req, res) => {
    res.status(202).json(await datesService.scanKeyDates(getAuthUserId(req)));
  }),
);

datesRouter.get(
  "/calendar.ics",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { from } = calendarQuerySchema.parse(req.query);
    const calendar = await datesService.getKeyDateCalendar(userId, from);
    res
      .status(200)
      .set({
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'attachment; filename="doclens-dates.ics"',
        "Cache-Control": "no-store",
      })
      .send(calendar);
  }),
);
