"use strict";

/**
 * Performance (2026-12-20): the orders list (GET /orders, every role) filters by company and an order-date range and
 * sorts by order date, then creation time. Only single-column indexes existed (company_id, status, …), so Postgres
 * read every order of the company and sorted them for each page.
 *
 * Built CONCURRENTLY: no lock that blocks reads or writes while it builds (sequelize-cli doesn't wrap a migration in a
 * transaction, which CONCURRENTLY requires). If it's interrupted it can leave an INVALID index behind — running
 * `down` then `up` again cleans that up.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.addIndex("orders", ["company_id", "order_date", "created_at"], {
      name: "orders_company_order_date_created",
      concurrently: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP INDEX CONCURRENTLY IF EXISTS "orders_company_order_date_created"');
  },
};
