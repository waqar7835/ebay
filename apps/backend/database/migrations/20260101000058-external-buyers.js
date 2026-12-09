"use strict";

// External buyers (decided 2026-12-09): a new portal role, EXTERNAL_BUYER, invited by a company's Admin. It buys the
// company's STOCK products marked for resale, paying from a prepaid credit balance.
//  - products.resale_enabled: the Admin's "Available for resale" switch (STOCK only; variations follow their main product).
//  - three_pl_profiles.resale_charge: what an External buyer pays per order shipped by this 3PL, in the 3PL's currency
//    (default 1).
//  - external_buyer_profiles.balance: the buyer's credit, in its own currency.
//  - external_credit_requests: top-ups the buyer asks for (receipt or cash), approved / rejected by the Admin or a
//    partner — who and when is kept.
//  - external_credit_ledger: every balance movement (approved top-up, order, manual adjustment) with the balance after it.
//  - orders.external_buyer_id: an External buyer's order has no Account Holder (account_holder_id becomes nullable; the
//    share snapshot is 0).
//  - subscription_plans.max_external_buyers: seat limit, starting at each plan's Account Holder limit.
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.query(`ALTER TYPE "enum_user_roles_role" ADD VALUE IF NOT EXISTS 'EXTERNAL_BUYER'`);

    await queryInterface.addColumn("products", "resale_enabled", { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false });
    await queryInterface.addColumn("three_pl_profiles", "resale_charge", {
      type: Sequelize.DECIMAL(12, 2),
      allowNull: false,
      defaultValue: 1,
    });

    await queryInterface.addColumn("subscription_plans", "max_external_buyers", { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 });
    await queryInterface.sequelize.query("UPDATE subscription_plans SET max_external_buyers = max_account_holders");

    await queryInterface.createTable("external_buyer_profiles", {
      user_id: {
        type: Sequelize.UUID,
        primaryKey: true,
        references: { model: "users", key: "id" },
        onDelete: "CASCADE",
      },
      balance: { type: Sequelize.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
    });

    await queryInterface.createTable("external_credit_requests", {
      id: { type: Sequelize.UUID, primaryKey: true, defaultValue: Sequelize.UUIDV4 },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: "companies", key: "id" }, onDelete: "CASCADE" },
      user_id: { type: Sequelize.UUID, allowNull: false, references: { model: "users", key: "id" }, onDelete: "CASCADE" },
      amount: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      currency: { type: Sequelize.STRING(3), allowNull: false },
      method: { type: Sequelize.ENUM("RECEIPT", "CASH"), allowNull: false },
      receipt_url: { type: Sequelize.STRING(512), allowNull: true },
      note: { type: Sequelize.TEXT, allowNull: true },
      status: { type: Sequelize.ENUM("SUBMITTED", "APPROVED", "REJECTED"), allowNull: false, defaultValue: "SUBMITTED" },
      reviewed_by_user_id: { type: Sequelize.UUID, allowNull: true, references: { model: "users", key: "id" }, onDelete: "SET NULL" },
      reviewed_at: { type: Sequelize.DATE, allowNull: true },
      review_note: { type: Sequelize.TEXT, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
    });
    await queryInterface.addIndex("external_credit_requests", ["company_id", "status"], { name: "external_credit_requests_company_status" });
    await queryInterface.addIndex("external_credit_requests", ["user_id"], { name: "external_credit_requests_user_id" });

    await queryInterface.addColumn("orders", "external_buyer_id", {
      type: Sequelize.UUID,
      allowNull: true,
      references: { model: "users", key: "id" },
      onDelete: "RESTRICT",
    });
    await queryInterface.addIndex("orders", ["external_buyer_id"], { name: "orders_external_buyer_id" });
    await queryInterface.sequelize.query("ALTER TABLE orders ALTER COLUMN account_holder_id DROP NOT NULL");

    await queryInterface.createTable("external_credit_ledger", {
      id: { type: Sequelize.UUID, primaryKey: true, defaultValue: Sequelize.UUIDV4 },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: "companies", key: "id" }, onDelete: "CASCADE" },
      user_id: { type: Sequelize.UUID, allowNull: false, references: { model: "users", key: "id" }, onDelete: "CASCADE" },
      type: { type: Sequelize.ENUM("TOPUP", "ORDER", "ADJUSTMENT"), allowNull: false },
      // Signed: + adds to the balance, − takes from it.
      amount: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      balance_after: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      currency: { type: Sequelize.STRING(3), allowNull: false },
      request_id: { type: Sequelize.UUID, allowNull: true, references: { model: "external_credit_requests", key: "id" }, onDelete: "SET NULL" },
      order_id: { type: Sequelize.UUID, allowNull: true, references: { model: "orders", key: "id" }, onDelete: "SET NULL" },
      note: { type: Sequelize.TEXT, allowNull: true },
      created_by_user_id: { type: Sequelize.UUID, allowNull: true, references: { model: "users", key: "id" }, onDelete: "SET NULL" },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
    });
    await queryInterface.addIndex("external_credit_ledger", ["user_id", "created_at"], { name: "external_credit_ledger_user_created" });
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.dropTable("external_credit_ledger");
    await queryInterface.removeIndex("orders", "orders_external_buyer_id");
    await queryInterface.removeColumn("orders", "external_buyer_id");
    // Fails while External orders exist (they have no Account Holder) — delete them first.
    await queryInterface.sequelize.query("ALTER TABLE orders ALTER COLUMN account_holder_id SET NOT NULL");
    await queryInterface.dropTable("external_credit_requests");
    await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "enum_external_credit_requests_method"`);
    await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "enum_external_credit_requests_status"`);
    await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "enum_external_credit_ledger_type"`);
    await queryInterface.dropTable("external_buyer_profiles");
    await queryInterface.removeColumn("subscription_plans", "max_external_buyers");
    await queryInterface.removeColumn("three_pl_profiles", "resale_charge");
    await queryInterface.removeColumn("products", "resale_enabled");
    // The EXTERNAL_BUYER enum value can't be dropped from Postgres; it's left in place.
  },
};
