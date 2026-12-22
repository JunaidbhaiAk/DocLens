import { z } from "zod";
import { isCalendarDay } from "./parseDate.js";

export const calendarQuerySchema = z.object({
  from: z
    .string({ required_error: "A start date is required." })
    .refine((value) => {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      return match !== null && isCalendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
    }, "The start date must be a real day, written YYYY-MM-DD."),
});
