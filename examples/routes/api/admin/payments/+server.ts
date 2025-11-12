import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { setupDatabase } from "$lib/server/db/schema";
import { env } from "$env/dynamic/private";

const db = setupDatabase(env.LNUTS_DB_PATH || "./data/lnuts.db");

export const GET: RequestHandler = async ({ url }) => {
  try {
    const page = parseInt(url.searchParams.get("page") || "1", 10);
    const limit = parseInt(url.searchParams.get("limit") || "20", 10);
    const status = url.searchParams.get("status");
    const alias = url.searchParams.get("alias");

    const offset = (page - 1) * limit;

    // Build query with filters
    let query =
      "SELECT * FROM payments ORDER BY created_at DESC LIMIT ? OFFSET ?";
    let params: any[] = [limit, offset];

    if (status || alias) {
      query = "SELECT * FROM payments WHERE ";
      const conditions: string[] = [];

      if (status) {
        conditions.push("status = ?");
        params.push(status);
      }

      if (alias) {
        conditions.push("alias = ?");
        params.push(alias);
      }

      query +=
        conditions.join(" AND ") + " ORDER BY created_at DESC LIMIT ? OFFSET ?";
      params.push(limit, offset);
    }

    const payments = db.prepare(query).all(...params) as any[];

    // Get total count
    let totalCountQuery = "SELECT COUNT(*) as count FROM payments";
    let totalCountParams: any[] = [];

    if (status || alias) {
      totalCountQuery = "SELECT COUNT(*) as count FROM payments WHERE ";
      const conditions: string[] = [];

      if (status) {
        conditions.push("status = ?");
        totalCountParams.push(status);
      }

      if (alias) {
        conditions.push("alias = ?");
        totalCountParams.push(alias);
      }

      totalCountQuery += conditions.join(" AND ");
    }

    const total = db.prepare(totalCountQuery).get(...totalCountParams) as any;

    return json({
      payments,
      pagination: {
        page,
        limit,
        total: total.count,
        pages: Math.ceil(total.count / limit),
      },
    });
  } catch (error) {
    console.error("Error getting payments:", error);
    return json({ error: "Failed to fetch payments" }, { status: 500 });
  }
};
