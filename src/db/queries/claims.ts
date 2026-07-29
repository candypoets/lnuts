import type { Database } from "better-sqlite3";
import type { ClaimData } from "../../types/index.js";

export function createClaimQueries(db: Database) {
  return {
    getByAlias(alias: string): ClaimData | undefined {
      return db.prepare("SELECT * FROM claims WHERE alias = ?").get(alias) as
        | ClaimData
        | undefined;
    },

    getByPubkey(pubkey: string): ClaimData[] {
      return db
        .prepare(
          "SELECT * FROM claims WHERE pubkey = ? ORDER BY claimed_at DESC, alias ASC",
        )
        .all(pubkey) as ClaimData[];
    },

    getDeletedAt(pubkey: string): number | undefined {
      const result = db
        .prepare("SELECT deleted_at FROM claim_tombstones WHERE pubkey = ?")
        .get(pubkey) as { deleted_at: number } | undefined;
      return result?.deleted_at;
    },

    exists(alias: string): boolean {
      const result = db
        .prepare("SELECT 1 FROM claims WHERE alias = ?")
        .get(alias);
      return !!result;
    },

    existsForDifferentPubkey(alias: string, pubkey: string): boolean {
      const result = db
        .prepare("SELECT 1 FROM claims WHERE alias = ? AND pubkey != ?")
        .get(alias, pubkey);
      return !!result;
    },

    create(claim: Omit<ClaimData, "claimed_at">): void {
      const stmt = db.prepare(`
        INSERT INTO claims (alias, pubkey, mint_url, relay_url, p2pk_pubkey, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      stmt.run(
        claim.alias,
        claim.pubkey,
        claim.mint_url,
        claim.relay_url || null,
        claim.p2pk_pubkey || null,
        claim.created_at,
      );
    },

    update(
      alias: string,
      updates: {
        mint_url?: string;
        relay_url?: string | null;
        p2pk_pubkey?: string | null;
        created_at?: number;
      },
    ): void {
      const stmt = db.prepare(`
        UPDATE claims
        SET mint_url = ?, relay_url = ?, p2pk_pubkey = ?, created_at = ?
        WHERE alias = ?
      `);
      stmt.run(
        updates.mint_url,
        updates.relay_url || null,
        updates.p2pk_pubkey || null,
        updates.created_at,
        alias,
      );
    },

    rename(
      currentAlias: string,
      pubkey: string,
      newAlias: string,
      updates: {
        mint_url: string;
        relay_url?: string | null;
        p2pk_pubkey?: string | null;
        created_at: number;
      },
    ): boolean {
      const result = db
        .prepare(
          `
          UPDATE claims
          SET alias = ?, mint_url = ?, relay_url = ?,
              p2pk_pubkey = ?, created_at = ?
          WHERE alias = ? AND pubkey = ?
        `,
        )
        .run(
          newAlias,
          updates.mint_url,
          updates.relay_url || null,
          updates.p2pk_pubkey || null,
          updates.created_at,
          currentAlias,
          pubkey,
        );
      return result.changes === 1;
    },

    delete(alias: string, pubkey: string, deletedAt: number): boolean {
      return db.transaction(() => {
        const result = db
          .prepare("DELETE FROM claims WHERE alias = ? AND pubkey = ?")
          .run(alias, pubkey);

        if (result.changes !== 1) {
          return false;
        }

        db.prepare(
          `
          INSERT INTO claim_tombstones (pubkey, deleted_at)
          VALUES (?, ?)
          ON CONFLICT(pubkey) DO UPDATE SET
            deleted_at = MAX(claim_tombstones.deleted_at, excluded.deleted_at)
        `,
        ).run(pubkey, deletedAt);
        return true;
      })();
    },
  };
}
