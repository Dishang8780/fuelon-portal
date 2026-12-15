function assertNoError({ error }) {
  if (error) throw error;
}

function groupBy(rows, key) {
  return rows.reduce((groups, row) => {
    const value = row[key];
    groups[value] = [...(groups[value] || []), row];
    return groups;
  }, {});
}

export async function fetchPortalState(client) {
  const [
    profilesResult,
    organizationsResult,
    ordersResult,
    orderItemsResult,
    invoicesResult,
    invoiceItemsResult,
    paymentsResult,
    notificationsResult,
    auditResult,
  ] = await Promise.all([
    client.from("profiles").select("*"),
    client.from("organizations").select("*"),
    client.from("orders").select("*").order("created_at", { ascending: false }),
    client.from("order_items").select("*"),
    client.from("invoices").select("*").order("created_at", { ascending: false }),
    client.from("invoice_items").select("*"),
    client.from("payments").select("*").order("recorded_at", { ascending: false }),
    client.from("notification_logs").select("*").order("created_at", { ascending: false }),
    client.from("audit_logs").select("*").order("created_at", { ascending: false }),
  ]);

  [
    profilesResult,
    organizationsResult,
    ordersResult,
    orderItemsResult,
    invoicesResult,
    invoiceItemsResult,
    paymentsResult,
    notificationsResult,
    auditResult,
  ].forEach(assertNoError);

  const orderItems = groupBy(orderItemsResult.data, "order_id");
  const invoiceItems = groupBy(invoiceItemsResult.data, "invoice_id");

  return {
    users: profilesResult.data.map(profile => ({
      id: profile.id,
      name: profile.name,
      email: profile.email,
      role: profile.role,
      orgId: profile.organization_id,
      permissions: profile.permissions || {},
    })),
    organizations: organizationsResult.data.map(org => ({
      id: org.id,
      name: org.name,
      code: org.code,
      customerAdminId: org.customer_admin_id,
      phone: org.phone,
      status: org.status,
    })),
    orders: ordersResult.data.map(order => ({
      id: order.id,
      orgId: order.organization_id,
      placedBy: order.placed_by,
      placedByName: order.placed_by_name,
      createdAt: order.created_at,
      items: (orderItems[order.id] || []).map(item => ({
        name: item.name,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unit_price),
      })),
      amount: Number(order.amount),
      status: order.status,
      approvedBy: order.approved_by,
      approvedAt: order.approved_at,
    })),
    invoices: invoicesResult.data.map(invoice => ({
      id: invoice.id,
      orgId: invoice.organization_id,
      orderId: invoice.order_id,
      createdBy: invoice.created_by,
      createdByName: invoice.created_by_name,
      createdAt: invoice.created_at,
      items: (invoiceItems[invoice.id] || []).map(item => ({
        name: item.name,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unit_price),
      })),
      amount: Number(invoice.amount),
      status: invoice.status,
    })),
    payments: paymentsResult.data.map(payment => ({
      id: payment.id,
      orgId: payment.organization_id,
      invoiceId: payment.invoice_id,
      mode: payment.mode,
      reference: payment.reference,
      amount: Number(payment.amount),
      date: payment.payment_date,
      recordedBy: payment.recorded_by,
      recordedByName: payment.recorded_by_name,
      recordedAt: payment.recorded_at,
    })),
    notifications: notificationsResult.data.map(notification => ({
      id: notification.id,
      orgId: notification.organization_id,
      type: notification.type,
      recipient: notification.recipient,
      message: notification.message,
      status: notification.status,
      createdAt: notification.created_at,
    })),
    audit: auditResult.data.map(entry => ({
      id: entry.id,
      orgId: entry.organization_id,
      actor: entry.actor_name,
      action: entry.action,
      details: entry.details,
      createdAt: entry.created_at,
    })),
  };
}

export async function signIn(client, email, password) {
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data.user;
}

export async function signUpCustomer(client, signup) {
  const email = signup.email.trim().toLowerCase();
  const { data, error } = await client.auth.signUp({
    email,
    password: signup.password,
    options: {
      data: {
        name: signup.adminName.trim(),
      },
    },
  });
  if (error) throw error;
  let user = data.user;

  if (!data.session) {
    const login = await client.auth.signInWithPassword({
      email,
      password: signup.password,
    });
    if (login.error) throw login.error;
    user = login.data.user;
  }

  const workspace = await client.rpc("create_customer_workspace", {
    organization_name: signup.organizationName.trim(),
    organization_code: signup.organizationCode.trim().toUpperCase(),
    phone: signup.phone.trim(),
  });
  if (workspace.error) throw workspace.error;

  return user;
}

export async function createOrder(client, organizationId, items) {
  const { error } = await client.rpc("create_order", {
    organization_id: organizationId,
    items: items.map(item => ({
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unitPrice,
    })),
  });
  if (error) throw error;
}

export async function approveOrder(client, orderId) {
  const { error } = await client.rpc("approve_order", { order_id: orderId });
  if (error) throw error;
}

export async function createInvoice(client, orderId) {
  const { error } = await client.rpc("create_invoice", { order_id: orderId });
  if (error) throw error;
}

export async function approveInvoice(client, invoiceId) {
  const { error } = await client.rpc("approve_invoice", { invoice_id: invoiceId });
  if (error) throw error;
}

export async function recordPayment(client, payment) {
  const { error } = await client.rpc("record_payment", {
    invoice_id: payment.invoiceId,
    mode: payment.mode,
    reference: payment.reference,
    amount: payment.amount,
    payment_date: payment.date,
  });
  if (error) throw error;
}
