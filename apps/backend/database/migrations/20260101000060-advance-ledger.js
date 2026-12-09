"use strict";

// Account Holder advance ledger (decided 2026-12-09), like the External credit ledger:
//  - account_holder_advance_ledger: append-only, one row per change of an Account Holder's advance balance — deposit
//    added / edited / deleted, an invoice paying dropship products from it, an invoice giving it back (deleted, voided,
//    re-issued) — with the balance right after, who did it (id + name snapshot) and the invoice number snapshot.
//  - companies.advance_low_balance_threshold: the "Low balance" limit on the dashboard (default 10, read in each
//    Account Holder's own currency).
// Backfill: every existing deposit (+, at its created_at, by its creator) and invoice usage (−, at its created_at)
// becomes a ledger row, in time order, with the running balance.
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.createTable("account_holder_advance_ledger", {
      id: { type: Sequelize.UUID, primaryKey: true, defaultValue: Sequelize.UUIDV4 },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: "companies", key: "id" }, onDelete: "CASCADE" },
      account_holder_id: { type: Sequelize.UUID, allowNull: false, references: { model: "users", key: "id" }, onDelete: "CASCADE" },
      type: {
        type: Sequelize.ENUM("DEPOSIT", "DEPOSIT_EDITED", "DEPOSIT_DELETED", "INVOICE", "INVOICE_RELEASED"),
        allowNull: false,
      },
      amount: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      balance_after: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      currency: { type: Sequelize.STRING(3), allowNull: false },
      advance_id: { type: Sequelize.UUID, allowNull: true, references: { model: "account_holder_advances", key: "id" }, onDelete: "SET NULL" },
      invoice_id: { type: Sequelize.UUID, allowNull: true, references: { model: "invoices", key: "id" }, onDelete: "SET NULL" },
      invoice_number: { type: Sequelize.STRING, allowNull: true },
      note: { type: Sequelize.TEXT, allowNull: true },
      created_by_user_id: { type: Sequelize.UUID, allowNull: true, references: { model: "users", key: "id" }, onDelete: "SET NULL" },
      created_by_name: { type: Sequelize.STRING, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
    });
    await queryInterface.addIndex("account_holder_advance_ledger", ["account_holder_id", "created_at"], {
      name: "advance_ledger_holder_created",
    });

    await queryInterface.addColumn("companies", "advance_low_balance_threshold", {
      type: Sequelize.DECIMAL(12, 2),
      allowNull: false,
      defaultValue: 10,
    });

    const [events] = await queryInterface.sequelize.query(`
      SELECT * FROM (
        SELECT a.company_id, a.account_holder_id, 'DEPOSIT' AS type, a.amount AS amount, a.id AS advance_id,
               NULL::uuid AS invoice_id, NULL AS invoice_number, a.note, a.created_by_user_id,
               COALESCE(c.name, c.email) AS created_by_name, a.created_at
        FROM account_holder_advances a LEFT JOIN users c ON c.id = a.created_by_user_id
        UNION ALL
        SELECT a.company_id, a.account_holder_id, 'INVOICE', -u.amount, a.id, u.invoice_id, i.invoice_number,
               NULL, i.generated_by_user_id, COALESCE(g.name, g.email), u.created_at
        FROM account_holder_advance_usages u
        JOIN account_holder_advances a ON a.id = u.advance_id
        JOIN invoices i ON i.id = u.invoice_id
        LEFT JOIN users g ON g.id = i.generated_by_user_id
      ) e ORDER BY account_holder_id, created_at, type
    `);
    const [holders] = await queryInterface.sequelize.query(
      `SELECT id, currency FROM users WHERE id IN (SELECT DISTINCT account_holder_id FROM account_holder_advances)`,
    );
    const currencyOf = new Map(holders.map((h) => [h.id, h.currency || "GBP"]));

    // One invoice can use several deposits: merge its usages into one INVOICE row.
    const rows = [];
    const balances = new Map();
    for (const e of events) {
      const amount = Number(e.amount);
      const prev = rows[rows.length - 1];
      const balance = Math.round(((balances.get(e.account_holder_id) ?? 0) + amount) * 100) / 100;
      balances.set(e.account_holder_id, balance);
      if (e.type === "INVOICE" && prev && prev.type === "INVOICE" && prev.invoice_id === e.invoice_id) {
        prev.amount = Math.round((prev.amount + amount) * 100) / 100;
        prev.balance_after = balance;
        prev.advance_id = null;
        continue;
      }
      rows.push({
        id: require("crypto").randomUUID(),
        company_id: e.company_id,
        account_holder_id: e.account_holder_id,
        type: e.type,
        amount,
        balance_after: balance,
        currency: currencyOf.get(e.account_holder_id) ?? "GBP",
        advance_id: e.advance_id,
        invoice_id: e.invoice_id,
        invoice_number: e.invoice_number,
        note: e.note,
        created_by_user_id: e.created_by_user_id,
        created_by_name: e.created_by_name,
        created_at: e.created_at,
        updated_at: e.created_at,
      });
    }
    if (rows.length) await queryInterface.bulkInsert("account_holder_advance_ledger", rows);
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn("companies", "advance_low_balance_threshold");
    await queryInterface.dropTable("account_holder_advance_ledger");
    await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "enum_account_holder_advance_ledger_type"`);
  },
};
