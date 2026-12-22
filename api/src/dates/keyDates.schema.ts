import { z } from "zod";
import { KEY_DATE_TYPES } from "./dates.types.js";

const rawKeyDateSchema = z.object({
  type: z.enum(KEY_DATE_TYPES),
  title: z.string().trim().min(1).max(200),
  quote: z.string().trim().min(1).max(1000),
  dateText: z.string().trim().min(1).max(200),
  // Only ever compared with the parsed date, so anything unusable just means "no exact date".
  date: z.string().max(40).nullish().catch(null),
});

export type RawKeyDate = z.infer<typeof rawKeyDateSchema>;

// One malformed item must not cost the rest. A list with nothing usable in it is bad output.
export const keyDatesResponseSchema = z
  .union([z.array(z.unknown()), z.object({ items: z.array(z.unknown()) }).transform((v) => v.items)])
  .transform((list, ctx): RawKeyDate[] => {
    const items = list.flatMap((entry) => {
      const parsed = rawKeyDateSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
    if (list.length > 0 && items.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "No usable items" });
      return z.NEVER;
    }
    return items;
  });
