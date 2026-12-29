import "server-only";

import type { Stocktake, Transfer } from "@/lib/domain/types";

/** A transfer in the list. Its items are read when it is opened. */
export type TransferSummary = Pick<
  Transfer,
  "id" | "sourceLocationId" | "destinationLocationId" | "status" | "requestedBy" | "createdAt"
> & { lineCount: number };

/** A stock count in the list. A full count has a line for every item in the store. */
export type StocktakeSummary = Pick<
  Stocktake,
  "id" | "locationId" | "initiatedBy" | "status" | "countType" | "createdAt"
> & {
  lineCount: number;
  countedCount: number;
  /** Units over or under, added up without letting them cancel out. */
  unitVariance: number;
  /** Lines that are off by HIGH_VARIANCE_UNITS or more. */
  highVarianceCount: number;
};

export interface SummaryList<T, Status extends string> {
  rows: T[];
  /** Every one there is, not only the rows listed. */
  countByStatus: Partial<Record<Status, number>>;
}

export const HIGH_VARIANCE_UNITS = 10;
const LIST_LIMIT = 100;

/**
 * The location rule the inventory pages share: owners and managers see the
 * whole company, everyone else only the locations they are assigned to.
 */
export function locationsVisibleTo(employee: { roleKey: string; locationIds?: string[] | null }): string[] | null {
  return employee.roleKey === "owner" || employee.roleKey === "manager" ? null : employee.locationIds ?? [];
}

/** Open transfers first, then the latest ones. */
export async function readTransferList(
  organizationId: string,
  locationIds: string[] | null,
): Promise<SummaryList<TransferSummary, Transfer["status"]>> {
  // These lists need the database; the JSON-file store has no use for them.
  if (!process.env.USE_POSTGRES) return { rows: [], countByStatus: {} };
  const { orgQuery } = await import("@/lib/supabase-rest");
  const { rows: [{ data }] } = await orgQuery(
    organizationId,
    `WITH visible AS (
       SELECT * FROM transfers t
        WHERE t.organization_id = $1
          AND ($2::uuid[] IS NULL OR t.source_location_id = ANY($2::uuid[]) OR t.destination_location_id = ANY($2::uuid[]))
     ), listed AS (
       SELECT * FROM visible ORDER BY status IN ('requested', 'in_transit') DESC, created_at DESC LIMIT $3
     )
     SELECT json_build_object(
       'countByStatus', (SELECT coalesce(json_object_agg(status, n), '{}') FROM (SELECT status, count(*) AS n FROM visible GROUP BY status) c),
       'rows', (SELECT coalesce(json_agg(json_build_object(
                  'id', t.id, 'sourceLocationId', t.source_location_id, 'destinationLocationId', t.destination_location_id,
                  'status', t.status, 'requestedBy', coalesce(t.requested_by::text, ''), 'createdAt', t.created_at,
                  'lineCount', (SELECT count(*) FROM transfer_lines l WHERE l.transfer_id = t.id)
                ) ORDER BY t.status IN ('requested', 'in_transit') DESC, t.created_at DESC), '[]') FROM listed t)
     ) AS data`,
    [organizationId, locationIds, LIST_LIMIT],
  );
  return data as SummaryList<TransferSummary, Transfer["status"]>;
}

/** Counts still open first, then the latest ones. */
export async function readStocktakeList(
  organizationId: string,
  locationIds: string[] | null,
): Promise<SummaryList<StocktakeSummary, Stocktake["status"]>> {
  if (!process.env.USE_POSTGRES) return { rows: [], countByStatus: {} };
  const { orgQuery } = await import("@/lib/supabase-rest");
  const { rows: [{ data }] } = await orgQuery(
    organizationId,
    `WITH visible AS (
       SELECT * FROM stocktakes s
        WHERE s.organization_id = $1 AND ($2::uuid[] IS NULL OR s.location_id = ANY($2::uuid[]))
     ), listed AS (
       SELECT * FROM visible ORDER BY status IN ('in_progress', 'pending_review') DESC, created_at DESC LIMIT $3
     )
     SELECT json_build_object(
       'countByStatus', (SELECT coalesce(json_object_agg(status, n), '{}') FROM (SELECT status, count(*) AS n FROM visible GROUP BY status) c),
       'rows', (SELECT coalesce(json_agg(json_build_object(
                  'id', s.id, 'locationId', s.location_id, 'initiatedBy', coalesce(s.initiated_by::text, ''),
                  'status', s.status, 'countType', s.count_type, 'createdAt', s.created_at,
                  'lineCount', l.lines, 'countedCount', l.counted, 'unitVariance', l.variance, 'highVarianceCount', l.high
                ) ORDER BY s.status IN ('in_progress', 'pending_review') DESC, s.created_at DESC), '[]')
                  FROM listed s
                  CROSS JOIN LATERAL (
                    SELECT count(*) AS lines, count(counted_qty) AS counted,
                           coalesce(sum(abs(variance)), 0) AS variance,
                           count(*) FILTER (WHERE abs(variance) >= $4) AS high
                      FROM stocktake_lines WHERE stocktake_id = s.id
                  ) l)
     ) AS data`,
    [organizationId, locationIds, LIST_LIMIT, HIGH_VARIANCE_UNITS],
  );
  return data as SummaryList<StocktakeSummary, Stocktake["status"]>;
}
