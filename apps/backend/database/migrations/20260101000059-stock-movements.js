"use strict";

// Stock history (decided 2026-12-09): a STOCK product's units at a 3PL now change only through recorded movements —
// "Add stock" / "Remove stock" (Admin / Staff with canManageStock, the product's Stock Owner, the 3PL for its own
// warehouse), the initial quantity on product create, orders (taken / put back) and a 3PL taken off the product.
// product_stocks.quantity stays the current figure; each movement keeps the change and that 3PL's quantity after it.
// Existing quantities get one OPENING movement each, so the history adds up from today.
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.createTable("stock_movements", {
      id: { type: Sequelize.UUID, primaryKey: true, defaultValue: Sequelize.UUIDV4 },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: "companies", key: "id" }, onDelete: "CASCADE" },
      product_id: { type: Sequelize.UUID, allowNull: false, references: { model: "products", key: "id" }, onDelete: "CASCADE" },
      // Kept when the 3PL is later taken off the product (its product_stocks row is deleted).
      three_pl_id: { type: Sequelize.UUID, allowNull: true, references: { model: "users", key: "id" }, onDelete: "SET NULL" },
      type: {
        type: Sequelize.ENUM("OPENING", "INITIAL", "ADDED", "REMOVED", "ORDER", "ORDER_RETURN", "THREE_PL_REMOVED"),
        allowNull: false,
      },
      delta: { type: Sequelize.INTEGER, allowNull: false },
      quantity_after: { type: Sequelize.INTEGER, allowNull: false },
      order_id: { type: Sequelize.UUID, allowNull: true, references: { model: "orders", key: "id" }, onDelete: "SET NULL" },
      order_ref: { type: Sequelize.STRING, allowNull: true },
      note: { type: Sequelize.TEXT, allowNull: true },
      // Portal or backoffice account (no FK: it can be either table); the name is kept as it was then.
      created_by_id: { type: Sequelize.UUID, allowNull: true },
      created_by_name: { type: Sequelize.STRING, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal("NOW()") },
    });
    await queryInterface.addIndex("stock_movements", ["product_id", "created_at"], { name: "stock_movements_product_created" });
    await queryInterface.addIndex("stock_movements", ["company_id", "created_at"], { name: "stock_movements_company_created" });

    await queryInterface.sequelize.query(`
      INSERT INTO stock_movements (id, company_id, product_id, three_pl_id, type, delta, quantity_after, note, created_at)
      SELECT gen_random_uuid(), p.company_id, ps.product_id, ps.three_pl_id, 'OPENING', ps.quantity, ps.quantity,
             'Stock on hand when the history started', NOW()
      FROM product_stocks ps JOIN products p ON p.id = ps.product_id
    `);
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable("stock_movements");
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_stock_movements_type"');
  },
};
