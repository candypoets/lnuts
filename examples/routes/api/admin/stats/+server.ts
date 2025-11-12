import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { setupDatabase } from "$lib/server/db/schema";
import { env } from "$env/dynamic/private";

const db = setupDatabase(env.LNUTS_DB_PATH || "./data/lnuts.db");

export const GET: RequestHandler = async () => {
  try {
    // Get system stats
    const totalClaims = db
      .prepare("SELECT COUNT(*) as count FROM claims")
      .get() as any;
    const totalPayments = db
      .prepare("SELECT COUNT(*) as count FROM payments")
      .get() as any;
    const pendingPayments = db
      .prepare(
        'SELECT COUNT(*) as count FROM payments WHERE status = "pending"',
      )
      .get() as any;
    const mintedPayments = db
      .prepare('SELECT COUNT(*) as count FROM payments WHERE status = "minted"')
      .get() as any;
    const deliveredPayments = db
      .prepare(
        'SELECT COUNT(*) as count FROM payments WHERE status = "delivered"',
      )
      .get() as any;
    const failedPayments = db
      .prepare('SELECT COUNT(*) as count FROM payments WHERE status = "failed"')
      .get() as any;
    const failedDeliveries = db
      .prepare("SELECT COUNT(*) as count FROM failed_deliveries")
      .get() as any;

    const stats = {
      total_claims: totalClaims.count,
      total_payments: totalPayments.count,
      pending_payments: pendingPayments.count,
      minted_payments: mintedPayments.count,
      delivered_payments: deliveredPayments.count,
      failed_payments: failedPayments.count,
      failed_deliveries: failedDeliveries.count,
      timestamp: new Date().toISOString(),
    };

    return json(stats);
  } catch (error) {
    console.error("Error getting admin stats:", error);
    return json({ error: "Failed to fetch stats" }, { status: 500 });
  }
};
