import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { setupDatabase } from "$lib/server/db/schema";
import { env } from "$env/dynamic/private";

const db = setupDatabase(env.LNUTS_DB_PATH || "./data/lnuts.db");

export const GET: RequestHandler = async ({ url }) => {
  try {
    const page = parseInt(url.searchParams.get("page") || "1", 10);
    const limit = parseInt(url.searchParams.get("limit") || "20", 10);
    const offset = (page - 1) * limit;

    // Get claims with pagination
    const claims = db
      .prepare(
        `
      SELECT c.*, p.amount, p.status, p.created_at as payment_created_at
      FROM claims c
      LEFT JOIN (
        SELECT alias, MAX(amount) as amount, status, created_at
        FROM payments
        GROUP BY alias
      ) p ON c.alias = p.alias
      ORDER BY c.claimed_at DESC
      LIMIT ? OFFSET ?
    `,
      )
      .all(limit, offset) as any[];

    // Get total count
    const total = db
      .prepare("SELECT COUNT(*) as count FROM claims")
      .get() as any;

    return json({
      claims,
      pagination: {
        page,
        limit,
        total: total.count,
        pages: Math.ceil(total.count / limit),
      },
    });
  } catch (error) {
    console.error("Error getting claims:", error);
    return json({ error: "Failed to fetch claims" }, { status: 500 });
  }
};
