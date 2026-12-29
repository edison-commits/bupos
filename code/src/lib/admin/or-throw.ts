import type { ActionResult } from "@/lib/admin/action-result";

/** Turns a refused back office action into an error, for forms that show errors in a catch. */
export function orThrow(result: ActionResult): void {
  if (!result.ok) throw new Error(result.error);
}
