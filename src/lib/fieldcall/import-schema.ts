import { z } from "zod";
import { facilityInfoSchema, inspectionFormSchema } from "@/lib/validators/inspection";

/**
 * Draft-time schema: the same form schema, but facilityName and inspectorName may be blank.
 * The wizard still enforces both at submit; getDefaultFormValues starts facilityName at "".
 */
export const importFormSchema = inspectionFormSchema.extend({
  facilityInfo: facilityInfoSchema.extend({ facilityName: z.string(), inspectorName: z.string() }),
});
