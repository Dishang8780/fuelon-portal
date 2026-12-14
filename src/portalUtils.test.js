import test from "node:test";
import assert from "node:assert/strict";
import {
  can,
  getInvoicePaid,
  getOrderAmount,
  getReconciliationRows,
  makeCsv,
} from "./portalUtils.js";

test("order amount uses quantity and unit price", () => {
  assert.equal(getOrderAmount({
    items: [
      { quantity: 2, unitPrice: 50 },
      { quantity: 3, unitPrice: 10 },
    ],
  }), 130);
});

test("partial payments are summed for an invoice", () => {
  assert.equal(getInvoicePaid("INV-1", [
    { invoiceId: "INV-1", amount: 40 },
    { invoiceId: "INV-1", amount: 25 },
    { invoiceId: "INV-2", amount: 999 },
  ]), 65);
});

test("reconciliation exposes ordered, invoiced, paid, and balance", () => {
  const state = {
    organizations: [{ id: "ORG-1", name: "Test Co" }],
    orders: [{
      id: "ORD-1",
      orgId: "ORG-1",
      amount: 100,
      status: "Invoiced",
      placedByName: "Buyer",
      createdAt: "2026-01-01",
    }],
    invoices: [{ id: "INV-1", orderId: "ORD-1", amount: 90 }],
    payments: [{ invoiceId: "INV-1", amount: 30 }],
  };

  assert.deepEqual(getReconciliationRows(state)[0], {
    orderId: "ORD-1",
    orgId: "ORG-1",
    organization: "Test Co",
    status: "Invoiced",
    placedBy: "Buyer",
    date: "2026-01-01",
    ordered: 100,
    invoiced: 90,
    paid: 30,
    balanceDue: 60,
    invoiceId: "INV-1",
  });
});

test("platform admin bypasses granular permission checks", () => {
  assert.equal(can({ role: "platform_admin", permissions: {} }, "canRecordPayments"), true);
  assert.equal(can({ role: "team_member", permissions: { canRecordPayments: false } }, "canRecordPayments"), false);
});

test("CSV escaping preserves embedded quotes", () => {
  assert.equal(makeCsv([["A", 'He said "yes"']]), '"A","He said ""yes"""');
});
