export function getOrderAmount(order) {
  return order.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
}

export function getInvoiceAmount(invoice) {
  return invoice.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
}

export function getInvoicePaid(invoiceId, payments) {
  return payments
    .filter(payment => payment.invoiceId === invoiceId)
    .reduce((sum, payment) => sum + payment.amount, 0);
}

export function getReconciliationRows(state, orgId = null) {
  const filteredOrders = state.orders.filter(order => !orgId || order.orgId === orgId);

  return filteredOrders.map(order => {
    const invoice = state.invoices.find(item => item.orderId === order.id);
    const invoiced = invoice ? invoice.amount : 0;
    const paid = invoice ? getInvoicePaid(invoice.id, state.payments) : 0;

    return {
      orderId: order.id,
      orgId: order.orgId,
      organization: state.organizations.find(org => org.id === order.orgId)?.name || "Unknown",
      status: order.status,
      placedBy: order.placedByName,
      date: order.createdAt,
      ordered: order.amount,
      invoiced,
      paid,
      balanceDue: Math.max(0, invoiced - paid),
      invoiceId: invoice?.id || "",
    };
  });
}

export function can(user, permission) {
  if (!user) return false;
  if (user.role === "platform_admin") return true;
  return Boolean(user.permissions?.[permission]);
}

export function canAccessOrganization(user, orgId) {
  return user?.role === "platform_admin" || user?.orgId === orgId;
}

export function formatCurrency(amount) {
  return `₹${Number(amount || 0).toLocaleString("en-IN")}`;
}

export function formatDate(value, includeTime = false) {
  if (!value) return "—";
  const date = new Date(value);
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(includeTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(date);
}

export function createId(prefix, data) {
  const max = data.reduce((highest, item) => {
    const match = String(item.id).match(/(\d+)$/);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  return `${prefix}-${max + 1}`;
}

export function makeCsv(rows) {
  return rows
    .map(row =>
      row
        .map(value => `"${String(value ?? "").replace(/"/g, '""')}"`)
        .join(",")
    )
    .join("\n");
}

export function downloadCsv(filename, rows) {
  const csv = makeCsv(rows);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

