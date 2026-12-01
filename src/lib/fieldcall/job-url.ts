import "server-only";
import { getFieldcallConfig } from "./config";
import { isUuid } from "./ids";

/** Link to the job in FieldCall (for the banner), or null when not configured or the id is odd */
export function fieldcallJobUrl(fcpJobId: string | null): string | null {
  if (!fcpJobId || !isUuid(fcpJobId)) return null;
  const config = getFieldcallConfig();
  return config ? `${config.base}/jobs/${fcpJobId}` : null;
}
