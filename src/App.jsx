import { useEffect, useMemo, useState } from "react";
import "./App.css";
import { INITIAL_STATE, STORAGE_KEY } from "./portalData";
import {
  can,
  canAccessOrganization,
  createId,
  downloadCsv,
  formatCurrency,
  formatDate,
  getOrderAmount,
  getReconciliationRows,
} from "./portalUtils";
import { supabase } from "./supabaseClient";
import {
  approveInvoice as approveInvoiceApi,
  approveOrder as approveOrderApi,
  createInvoice as createInvoiceApi,
  createOrder as createOrderApi,
  fetchPortalState,
  recordPayment as recordPaymentApi,
  signIn,
  signUpCustomer,
} from "./supabaseApi";

const EMPTY_ORDER_ITEM = { name: "Diesel", quantity: 1, unitPrice: 92 };
const TODAY = new Date().toISOString().slice(0, 10);

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? JSON.parse(saved) : INITIAL_STATE;
  } catch {
    return INITIAL_STATE;
  }
}

function App() {
  const [state, setState] = useState(loadState);
  const [currentUserId, setCurrentUserId] = useState(
    () => sessionStorage.getItem("fuelon-user") || ""
  );
  const [activePage, setActivePage] = useState("Dashboard");
  const [feedback, setFeedback] = useState("");
  const [modal, setModal] = useState(null);
  const [login, setLogin] = useState({ email: "", password: "" });
  const [authMode, setAuthMode] = useState("signin");
  const [supabaseReady, setSupabaseReady] = useState(!supabase);
  const [authErrors, setAuthErrors] = useState({});
  const [showPassword, setShowPassword] = useState(false);
  const [showSignupPassword, setShowSignupPassword] = useState(false);
  const [signup, setSignup] = useState({
    organizationName: "",
    organizationCode: "",
    adminName: "",
    email: "",
    phone: "",
    password: "",
    confirmPassword: "",
  });
  const [organizationForm, setOrganizationForm] = useState({
    name: "",
    code: "",
    adminName: "",
    adminEmail: "",
    adminPassword: "",
    phone: "",
  });
  const [teamForm, setTeamForm] = useState({
    name: "",
    email: "",
    password: "",
    canPlaceOrders: true,
    canCreateInvoices: false,
    canApproveInvoices: false,
    canRecordPayments: false,
  });
  const [orderForm, setOrderForm] = useState({
    orgId: "",
    items: [{ ...EMPTY_ORDER_ITEM }],
  });
  const [paymentForm, setPaymentForm] = useState({
    invoiceId: "",
    mode: "UPI",
    reference: "",
    amount: "",
    date: TODAY,
  });
  const [filters, setFilters] = useState({
    search: "",
    orgId: "all",
    status: "all",
    user: "all",
    from: "",
    to: "",
  });

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  useEffect(() => {
    if (!supabase) return undefined;

    let mounted = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      if (data.session?.user) {
        setCurrentUserId(data.session.user.id);
        refreshSupabaseState();
      }
      setSupabaseReady(true);
    });

    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      if (session?.user) {
        setCurrentUserId(session.user.id);
        refreshSupabaseState();
      } else {
        setCurrentUserId("");
      }
    });

    return () => {
      mounted = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const currentUser = state.users.find(user => user.id === currentUserId);
  const isPlatformAdmin = currentUser?.role === "platform_admin";
  const tenantOrganizations = isPlatformAdmin
    ? state.organizations
    : state.organizations.filter(org => org.id === currentUser?.orgId);

  const visibleOrganizations = useMemo(
    () => tenantOrganizations,
    [tenantOrganizations]
  );

  const pageNames = useMemo(() => {
    const base = ["Dashboard", "Orders", "Invoices", "Payments", "Reconciliation", "Notifications", "Audit"];
    if (isPlatformAdmin) return ["Dashboard", "Organizations", ...base.slice(1)];
    if (currentUser?.role === "customer_admin") return ["Dashboard", "Team", ...base.slice(1)];
    return base;
  }, [isPlatformAdmin, currentUser]);

  const scopedOrders = useMemo(
    () => state.orders.filter(order =>
      canAccessOrganization(currentUser, order.orgId)
    ),
    [state.orders, currentUser]
  );

  const scopedInvoices = useMemo(
    () => state.invoices.filter(invoice =>
      canAccessOrganization(currentUser, invoice.orgId)
    ),
    [state.invoices, currentUser]
  );

  const scopedPayments = useMemo(
    () => state.payments.filter(payment =>
      canAccessOrganization(currentUser, payment.orgId)
    ),
    [state.payments, currentUser]
  );

  const ledgerRows = useMemo(
    () => getReconciliationRows(state, isPlatformAdmin ? null : currentUser?.orgId),
    [state, isPlatformAdmin, currentUser]
  );

  const filteredLedger = useMemo(() => {
    const search = filters.search.trim().toLowerCase();
    return ledgerRows.filter(row => {
      const matchesSearch = !search ||
        `${row.orderId} ${row.organization} ${row.invoiceId} ${row.placedBy}`
          .toLowerCase()
          .includes(search);
      const matchesOrg = filters.orgId === "all" || row.orgId === filters.orgId;
      const matchesStatus = filters.status === "all" || row.status === filters.status;
      const matchesUser = filters.user === "all" || row.placedBy === filters.user;
      const rowDate = new Date(row.date).toISOString().slice(0, 10);
      const matchesFrom = !filters.from || rowDate >= filters.from;
      const matchesTo = !filters.to || rowDate <= filters.to;
      return matchesSearch && matchesOrg && matchesStatus && matchesUser && matchesFrom && matchesTo;
    });
  }, [ledgerRows, filters]);

  function notify(message, type, orgId, recipient) {
    const notification = {
      id: createId("NOT", state.notifications),
      orgId,
      type,
      recipient,
      message,
      status: "Sent (simulated)",
      createdAt: new Date().toISOString(),
    };
    setState(previous => ({
      ...previous,
      notifications: [notification, ...previous.notifications],
    }));
  }

  function audit(action, details, orgId = currentUser?.orgId || null, actor = currentUser?.name || "System") {
    const entry = {
      id: createId("AUD", state.audit),
      orgId,
      actor,
      action,
      details,
      createdAt: new Date().toISOString(),
    };
    setState(previous => ({
      ...previous,
      audit: [entry, ...previous.audit],
    }));
  }

  function showFeedback(message) {
    setFeedback(message);
    window.setTimeout(() => setFeedback(""), 2800);
  }

  async function refreshSupabaseState() {
    if (!supabase) return;
    const portalState = await fetchPortalState(supabase);
    setState(portalState);
  }

  async function handleLogin(event) {
    event.preventDefault();
    setAuthErrors({});
    if (supabase) {
      try {
        const user = await signIn(supabase, login.email.trim(), login.password);
        await refreshSupabaseState();
        setCurrentUserId(user.id);
        setActivePage("Dashboard");
      } catch {
        setAuthErrors({ credentials: "Email or password is incorrect. Please try again." });
      }
      return;
    }

    const user = state.users.find(
      item => item.email.toLowerCase() === login.email.trim().toLowerCase()
        && item.password === login.password
    );
    if (!user) {
      setAuthErrors({ credentials: "Email or password is incorrect. Please try again." });
      return;
    }
    sessionStorage.setItem("fuelon-user", user.id);
    setCurrentUserId(user.id);
    setActivePage("Dashboard");
  }

  async function handleSignup(event) {
    event.preventDefault();
    setAuthErrors({});
    const email = signup.email.trim().toLowerCase();
    const code = signup.organizationCode.trim().toUpperCase();
    const phone = signup.phone.trim();
    const errors = {};

    if (!signup.organizationName.trim()) {
      errors.organizationName = "Enter your organization name.";
    }
    if (!/^[A-Z0-9-]{2,12}$/.test(code)) {
      errors.organizationCode = "Use 2–12 letters, numbers, or hyphens.";
    }
    if (!signup.adminName.trim()) {
      errors.adminName = "Enter the Customer Admin’s full name.";
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.email = "Enter a valid work email address.";
    }
    if (!/^[0-9]{10,15}$/.test(phone)) {
      errors.phone = "Enter 10–15 digits without spaces or symbols.";
    }
    if (signup.password.length < 8) {
      errors.password = "Use at least 8 characters.";
    }
    if (signup.password !== signup.confirmPassword) {
      errors.confirmPassword = "Passwords do not match.";
    }
    if (state.users.some(user => user.email.toLowerCase() === email)) {
      errors.email = "An account already exists with this email.";
    }
    if (state.organizations.some(org => org.code.toUpperCase() === code)) {
      errors.organizationCode = "This organization code is already in use.";
    }
    if (Object.keys(errors).length) {
      setAuthErrors(errors);
      return;
    }

    if (supabase) {
      try {
        const user = await signUpCustomer(supabase, signup);
        await refreshSupabaseState();
        setCurrentUserId(user.id);
        setActivePage("Dashboard");
        setSignup({
          organizationName: "",
          organizationCode: "",
          adminName: "",
          email: "",
          phone: "",
          password: "",
          confirmPassword: "",
        });
        showFeedback("Your workspace has been created.");
      } catch (error) {
        setAuthErrors({ email: error.message || "Unable to create this account." });
      }
      return;
    }

    const orgId = createId("ORG", state.organizations);
    const adminId = createId("USER", state.users);
    const admin = {
      id: adminId,
      name: signup.adminName.trim(),
      email,
      password: signup.password,
      role: "customer_admin",
      orgId,
      permissions: {
        canPlaceOrders: true,
        canApproveOrders: true,
        canCreateInvoices: true,
        canApproveInvoices: true,
        canRecordPayments: true,
      },
    };
    const organization = {
      id: orgId,
      name: signup.organizationName.trim(),
      code,
      customerAdminId: adminId,
      phone,
      status: "Active",
    };

    setState(previous => ({
      ...previous,
      organizations: [...previous.organizations, organization],
      users: [...previous.users, admin],
    }));
    audit(
      "Customer account created",
      `${organization.name} created a Customer Admin account.`,
      orgId,
      admin.name
    );
    sessionStorage.setItem("fuelon-user", admin.id);
    setCurrentUserId(admin.id);
    setActivePage("Dashboard");
    setSignup({
      organizationName: "",
      organizationCode: "",
      adminName: "",
      email: "",
      phone: "",
      password: "",
      confirmPassword: "",
    });
    showFeedback("Your workspace has been created.");
  }

  async function handleLogout() {
    if (supabase) await supabase.auth.signOut();
    sessionStorage.removeItem("fuelon-user");
    setCurrentUserId("");
    setLogin({ email: "", password: "" });
  }

  function createOrganization(event) {
    event.preventDefault();
    const emailTaken = state.users.some(
      user => user.email.toLowerCase() === organizationForm.adminEmail.trim().toLowerCase()
    );
    if (emailTaken) {
      showFeedback("That customer admin email is already in use.");
      return;
    }

    const orgId = createId("ORG", state.organizations);
    const adminId = createId("USER", state.users);
    const admin = {
      id: adminId,
      name: organizationForm.adminName.trim(),
      email: organizationForm.adminEmail.trim(),
      password: organizationForm.adminPassword,
      role: "customer_admin",
      orgId,
      permissions: {
        canPlaceOrders: true,
        canApproveOrders: true,
        canCreateInvoices: true,
        canApproveInvoices: true,
        canRecordPayments: true,
      },
    };
    const org = {
      id: orgId,
      name: organizationForm.name.trim(),
      code: organizationForm.code.trim().toUpperCase(),
      customerAdminId: adminId,
      phone: organizationForm.phone.trim(),
      status: "Active",
    };

    setState(previous => ({
      ...previous,
      organizations: [...previous.organizations, org],
      users: [...previous.users, admin],
    }));
    audit("Organization created", `${org.name} and its Customer Admin were created.`, orgId);
    setOrganizationForm({
      name: "",
      code: "",
      adminName: "",
      adminEmail: "",
      adminPassword: "",
      phone: "",
    });
    setModal(null);
    showFeedback("Organization and Customer Admin created.");
  }

  function createTeamMember(event) {
    event.preventDefault();
    const emailTaken = state.users.some(
      user => user.email.toLowerCase() === teamForm.email.trim().toLowerCase()
    );
    if (emailTaken) {
      showFeedback("That team member email is already in use.");
      return;
    }

    const user = {
      id: createId("USER", state.users),
      name: teamForm.name.trim(),
      email: teamForm.email.trim(),
      password: teamForm.password,
      role: "team_member",
      orgId: currentUser.orgId,
      permissions: {
        canPlaceOrders: teamForm.canPlaceOrders,
        canApproveOrders: false,
        canCreateInvoices: teamForm.canCreateInvoices,
        canApproveInvoices: teamForm.canApproveInvoices,
        canRecordPayments: teamForm.canRecordPayments,
      },
    };
    setState(previous => ({ ...previous, users: [...previous.users, user] }));
    audit("Team member added", `${user.name} was added with granular permissions.`);
    setTeamForm({
      name: "",
      email: "",
      password: "",
      canPlaceOrders: true,
      canCreateInvoices: false,
      canApproveInvoices: false,
      canRecordPayments: false,
    });
    setModal(null);
    showFeedback("Team member created.");
  }

  function updatePermissions(userId, permission, checked) {
    setState(previous => ({
      ...previous,
      users: previous.users.map(user =>
        user.id === userId
          ? {
            ...user,
            permissions: { ...user.permissions, [permission]: checked },
          }
          : user
      ),
    }));
    const target = state.users.find(user => user.id === userId);
    audit(
      "Permission changed",
      `${target?.name || "Team member"}: ${permission} set to ${checked}.`
    );
  }

  async function createOrder(event) {
    event.preventDefault();
    const orgId = isPlatformAdmin ? orderForm.orgId : currentUser.orgId;
    if (!orgId || !can(currentUser, "canPlaceOrders")) return;
    const items = orderForm.items.filter(item => item.name.trim() && item.quantity > 0 && item.unitPrice > 0);
    if (!items.length) {
      showFeedback("Add at least one valid order item.");
      return;
    }
    const amount = getOrderAmount({ items });
    const order = {
      id: createId("ORD", state.orders),
      orgId,
      placedBy: currentUser.id,
      placedByName: currentUser.name,
      createdAt: new Date().toISOString(),
      items,
      amount,
      status: "Pending",
      approvedBy: null,
      approvedAt: null,
    };
    if (supabase) {
      await createOrderApi(supabase, orgId, items);
      await refreshSupabaseState();
    } else {
      setState(previous => ({ ...previous, orders: [order, ...previous.orders] }));
    }
    audit("Order placed", `${order.id} for ${formatCurrency(amount)} was placed.`, orgId);
    const org = state.organizations.find(item => item.id === orgId);
    notify(
      `New order ${order.id} for ${formatCurrency(amount)} was placed.`,
      "Order placed",
      orgId,
      org?.phone || ""
    );
    setOrderForm({ orgId: "", items: [{ ...EMPTY_ORDER_ITEM }] });
    setModal(null);
    showFeedback("Order placed and WhatsApp notification logged.");
  }

  async function approveOrder(orderId) {
    const order = state.orders.find(item => item.id === orderId);
    if (!order || !can(currentUser, "canApproveOrders")) return;
    if (supabase) {
      await approveOrderApi(supabase, orderId);
      await refreshSupabaseState();
    } else {
      setState(previous => ({
        ...previous,
        orders: previous.orders.map(item =>
          item.id === orderId
            ? {
              ...item,
              status: "Approved",
              approvedBy: currentUser.id,
              approvedAt: new Date().toISOString(),
            }
            : item
        ),
      }));
    }
    audit("Order approved", `${order.id} was approved.`, order.orgId);
    const org = state.organizations.find(item => item.id === order.orgId);
    notify(
      `Order ${order.id} was approved and is ready for invoicing.`,
      "Order approved",
      order.orgId,
      org?.phone || ""
    );
    showFeedback("Order approved.");
  }

  async function createInvoice(orderId) {
    const order = state.orders.find(item => item.id === orderId);
    if (!order || order.status !== "Approved" || !can(currentUser, "canCreateInvoices")) return;
    const invoice = {
      id: createId("INV", state.invoices),
      orgId: order.orgId,
      orderId: order.id,
      createdBy: currentUser.id,
      createdByName: currentUser.name,
      createdAt: new Date().toISOString(),
      items: order.items,
      amount: order.amount,
      status: "Draft",
    };
    if (supabase) {
      await createInvoiceApi(supabase, orderId);
      await refreshSupabaseState();
    } else {
      setState(previous => ({
        ...previous,
        invoices: [invoice, ...previous.invoices],
        orders: previous.orders.map(item =>
          item.id === order.id ? { ...item, status: "Invoiced" } : item
        ),
      }));
    }
    audit("Invoice created", `${invoice.id} was created from ${order.id}.`, order.orgId);
    showFeedback("Invoice created as Draft.");
  }

  async function approveInvoice(invoiceId) {
    const invoice = state.invoices.find(item => item.id === invoiceId);
    if (!invoice || !can(currentUser, "canApproveInvoices")) return;
    if (supabase) {
      await approveInvoiceApi(supabase, invoiceId);
      await refreshSupabaseState();
    } else {
      setState(previous => ({
        ...previous,
        invoices: previous.invoices.map(item =>
          item.id === invoiceId ? { ...item, status: "Approved" } : item
        ),
      }));
    }
    audit("Invoice approved", `${invoice.id} was approved.`, invoice.orgId);
    showFeedback("Invoice approved.");
  }

  async function recordPayment(event) {
    event.preventDefault();
    const invoice = state.invoices.find(item => item.id === paymentForm.invoiceId);
    if (!invoice || invoice.status !== "Approved" || !can(currentUser, "canRecordPayments")) return;
    const amount = Number(paymentForm.amount);
    const paid = state.payments
      .filter(item => item.invoiceId === invoice.id)
      .reduce((sum, item) => sum + item.amount, 0);
    const outstanding = invoice.amount - paid;
    if (amount <= 0 || amount > outstanding) {
      showFeedback(`Payment must be between ₹1 and ${formatCurrency(outstanding)}.`);
      return;
    }
    const payment = {
      id: createId("PAY", state.payments),
      orgId: invoice.orgId,
      invoiceId: invoice.id,
      mode: paymentForm.mode,
      reference: paymentForm.reference.trim(),
      amount,
      date: paymentForm.date,
      recordedBy: currentUser.id,
      recordedByName: currentUser.name,
      recordedAt: new Date().toISOString(),
    };
    if (supabase) {
      await recordPaymentApi(supabase, payment);
      await refreshSupabaseState();
    } else {
      setState(previous => ({
        ...previous,
        payments: [payment, ...previous.payments],
      }));
    }
    audit("Payment recorded", `${payment.id} for ${formatCurrency(amount)} was recorded.`, invoice.orgId);
    const org = state.organizations.find(item => item.id === invoice.orgId);
    notify(
      `Payment of ${formatCurrency(amount)} was recorded against ${invoice.id}.`,
      "Payment recorded",
      invoice.orgId,
      org?.phone || ""
    );
    setPaymentForm({
      invoiceId: "",
      mode: "UPI",
      reference: "",
      amount: "",
      date: TODAY,
    });
    setModal(null);
    showFeedback("Payment recorded and WhatsApp notification logged.");
  }

  function exportLedger() {
    const rows = [
      ["Order", "Organization", "Status", "Placed By", "Date", "Ordered", "Invoiced", "Paid", "Balance Due", "Invoice"],
      ...filteredLedger.map(row => [
        row.orderId,
        row.organization,
        row.status,
        row.placedBy,
        formatDate(row.date),
        row.ordered,
        row.invoiced,
        row.paid,
        row.balanceDue,
        row.invoiceId,
      ]),
    ];
    downloadCsv("fuelon-reconciliation.csv", rows);
  }

  function resetDemo() {
    localStorage.removeItem(STORAGE_KEY);
    setState(INITIAL_STATE);
    showFeedback("Demo data restored.");
  }

  if (!supabaseReady) {
    return (
      <div className="login-shell">
        <div className="login-card">
          <p className="eyebrow">FUELON WORKSPACE</p>
          <h1>Loading secure workspace…</h1>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div className={`login-shell ${authMode === "signup" ? "signup-shell" : ""}`}>
        <div className="login-hero">
          <div className="login-brand">
            <div className="brand-mark">F</div>
            <div>
              <strong>FuelON</strong>
              <span>B2B Order & Payment Portal</span>
            </div>
          </div>
          <div className="hero-copy">
            <p className="eyebrow">ONE WORKSPACE. EVERY WORKFLOW.</p>
            <h2>Manage orders, invoices and payments with confidence.</h2>
            <p>Give each team the right access while keeping every organization’s data isolated.</p>
          </div>
          <div className="hero-benefits">
            <span><i>✓</i> Role-based access</span>
            <span><i>✓</i> Live reconciliation</span>
            <span><i>✓</i> Complete audit trail</span>
          </div>
        </div>
        <div className={`login-card ${authMode === "signup" ? "signup-card" : ""}`}>
          <div className="auth-tabs">
            <button
              type="button"
              className={authMode === "signin" ? "active" : ""}
              onClick={() => setAuthMode("signin")}
            >
              Sign in
            </button>
            <button
              type="button"
              className={authMode === "signup" ? "active" : ""}
              onClick={() => setAuthMode("signup")}
            >
              Create account
            </button>
          </div>

          {authMode === "signin" ? (
            <>
              <p className="eyebrow">SECURE WORKSPACE</p>
              <h1>Welcome back</h1>
              <p>Sign in to manage your organization’s orders, invoices, and reconciliations.</p>
              <form onSubmit={handleLogin} noValidate>
                <label>Email address</label>
                <input
                  required
                  type="email"
                  value={login.email}
                  onChange={event => {
                    setLogin({ ...login, email: event.target.value });
                    setAuthErrors({});
                  }}
                  placeholder="name@company.com"
                  aria-invalid={Boolean(authErrors.credentials)}
                />
                <label>Password</label>
                <div className="password-field">
                  <input
                    required
                    type={showPassword ? "text" : "password"}
                    value={login.password}
                    onChange={event => {
                      setLogin({ ...login, password: event.target.value });
                      setAuthErrors({});
                    }}
                    placeholder="Enter password"
                    aria-invalid={Boolean(authErrors.credentials)}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword(previous => !previous)}
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
                {authErrors.credentials && <p className="auth-error" role="alert">{authErrors.credentials}</p>}
                <button className="primary-button" type="submit">Sign in</button>
              </form>
              <div className="demo-accounts">
                <strong>Demo accounts</strong>
                <span>Platform: platform@fuelon.in / admin123</span>
                <span>Customer Admin: admin@acme.com / admin123</span>
                <span>Team Member: buyer@acme.com / member123</span>
              </div>
            </>
          ) : (
            <>
              <p className="eyebrow">START YOUR WORKSPACE</p>
              <h1>Create your account</h1>
              <p>Set up your organization and become its Customer Admin.</p>
              <form className="signup-form" onSubmit={handleSignup} noValidate>
                <div className="signup-grid">
                  <div>
                    <label>Organization name</label>
                    <input
                      required
                      value={signup.organizationName}
                      onChange={event => {
                        setSignup({ ...signup, organizationName: event.target.value });
                        setAuthErrors(previous => ({ ...previous, organizationName: "" }));
                      }}
                      placeholder="ABC Transport"
                      aria-invalid={Boolean(authErrors.organizationName)}
                    />
                    {authErrors.organizationName && <p className="auth-error">{authErrors.organizationName}</p>}
                  </div>
                  <div>
                    <label>Organization code</label>
                    <input
                      required
                      value={signup.organizationCode}
                      onChange={event => {
                        setSignup({ ...signup, organizationCode: event.target.value.toUpperCase() });
                        setAuthErrors(previous => ({ ...previous, organizationCode: "" }));
                      }}
                      placeholder="ABC"
                      maxLength="12"
                      pattern="[A-Za-z0-9-]{2,12}"
                      aria-invalid={Boolean(authErrors.organizationCode)}
                    />
                    {authErrors.organizationCode && <p className="auth-error">{authErrors.organizationCode}</p>}
                  </div>
                  <div>
                    <label>Your full name</label>
                    <input
                      required
                      value={signup.adminName}
                      onChange={event => {
                        setSignup({ ...signup, adminName: event.target.value });
                        setAuthErrors(previous => ({ ...previous, adminName: "" }));
                      }}
                      placeholder="Amit Sharma"
                      aria-invalid={Boolean(authErrors.adminName)}
                    />
                    {authErrors.adminName && <p className="auth-error">{authErrors.adminName}</p>}
                  </div>
                  <div>
                    <label>Work email</label>
                    <input
                      required
                      type="email"
                      value={signup.email}
                      onChange={event => {
                        setSignup({ ...signup, email: event.target.value });
                        setAuthErrors(previous => ({ ...previous, email: "" }));
                      }}
                      placeholder="admin@company.com"
                      aria-invalid={Boolean(authErrors.email)}
                    />
                    {authErrors.email && <p className="auth-error">{authErrors.email}</p>}
                  </div>
                  <div>
                    <label>WhatsApp number</label>
                    <input
                      required
                      value={signup.phone}
                      onChange={event => {
                        setSignup({ ...signup, phone: event.target.value });
                        setAuthErrors(previous => ({ ...previous, phone: "" }));
                      }}
                      placeholder="919876543210"
                      inputMode="tel"
                      pattern="[0-9]{10,15}"
                      aria-invalid={Boolean(authErrors.phone)}
                    />
                    {authErrors.phone && <p className="auth-error">{authErrors.phone}</p>}
                  </div>
                  <div>
                    <label>Password</label>
                    <div className="password-field">
                      <input
                        required
                        type={showSignupPassword ? "text" : "password"}
                        minLength="8"
                        value={signup.password}
                        onChange={event => {
                          setSignup({ ...signup, password: event.target.value });
                          setAuthErrors(previous => ({ ...previous, password: "" }));
                        }}
                        placeholder="Minimum 8 characters"
                        aria-invalid={Boolean(authErrors.password)}
                      />
                      <button
                        type="button"
                        aria-label={showSignupPassword ? "Hide password" : "Show password"}
                        onClick={() => setShowSignupPassword(previous => !previous)}
                      >
                        {showSignupPassword ? "Hide" : "Show"}
                      </button>
                    </div>
                    {authErrors.password && <p className="auth-error">{authErrors.password}</p>}
                  </div>
                  <div className="full-width">
                    <label>Confirm password</label>
                    <input
                      required
                      type="password"
                      minLength="8"
                      value={signup.confirmPassword}
                      onChange={event => {
                        setSignup({ ...signup, confirmPassword: event.target.value });
                        setAuthErrors(previous => ({ ...previous, confirmPassword: "" }));
                      }}
                      placeholder="Re-enter your password"
                      aria-invalid={Boolean(authErrors.confirmPassword)}
                    />
                    {authErrors.confirmPassword && <p className="auth-error">{authErrors.confirmPassword}</p>}
                  </div>
                </div>
                <button className="primary-button" type="submit">Create workspace</button>
                <small className="auth-note">By creating an account, you agree to use this demo workspace responsibly.</small>
              </form>
            </>
          )}
        </div>
        {feedback && <div className="toast">{feedback}</div>}
      </div>
    );
  }

  const organization = state.organizations.find(org => org.id === currentUser.orgId);
  const organizationUsers = state.users.filter(user => user.orgId === currentUser.orgId);
  const totalOrdered = ledgerRows.reduce((sum, row) => sum + row.ordered, 0);
  const totalInvoiced = ledgerRows.reduce((sum, row) => sum + row.invoiced, 0);
  const totalPaid = ledgerRows.reduce((sum, row) => sum + row.paid, 0);
  const totalDue = ledgerRows.reduce((sum, row) => sum + row.balanceDue, 0);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">F</div>
          <div>
            <strong>FuelON</strong>
            <span>B2B PORTAL</span>
          </div>
        </div>
        <p className="nav-label">WORKSPACE</p>
        <nav>
          {pageNames.map(name => (
            <button
              key={name}
              className={activePage === name ? "nav-item active" : "nav-item"}
              onClick={() => setActivePage(name)}
            >
              <span>{name === "Dashboard" ? "⌂" : name === "Organizations" ? "◎" : name === "Team" ? "♙" : name === "Orders" ? "▤" : name === "Invoices" ? "▧" : name === "Payments" ? "₹" : name === "Reconciliation" ? "↔" : name === "Notifications" ? "◉" : "◷"}</span>
              {name}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <p>{isPlatformAdmin ? "Platform control" : organization?.name}</p>
          <strong>{currentUser.name}</strong>
          <span>{currentUser.role.replaceAll("_", " ")}</span>
          <button onClick={handleLogout}>Sign out</button>
        </div>
      </aside>

      <main>
        <header className="topbar">
          <div>
            <span>FuelON</span> / <strong>{activePage}</strong>
          </div>
          <div className="topbar-status">
            <i></i> System operational
            <button onClick={resetDemo}>Reset demo</button>
          </div>
        </header>

        <section className="content">
          <div className="page-heading">
            <div>
              <p className="eyebrow">{isPlatformAdmin ? "PLATFORM CONTROL" : "CUSTOMER WORKSPACE"}</p>
              <h1>{activePage}</h1>
              <p>{activePage === "Dashboard" ? "A live view of order-to-payment performance." : "Manage your B2B workflow with role-based controls."}</p>
            </div>
            {activePage === "Dashboard" && can(currentUser, "canPlaceOrders") && (
              <button className="primary-button" onClick={() => setModal("order")}>+ Create order</button>
            )}
            {activePage === "Organizations" && (
              <button className="primary-button" onClick={() => setModal("organization")}>+ Add organization</button>
            )}
            {activePage === "Team" && (
              <button className="primary-button" onClick={() => setModal("team")}>+ Add team member</button>
            )}
            {activePage === "Payments" && can(currentUser, "canRecordPayments") && (
              <button className="primary-button" onClick={() => setModal("payment")}>+ Record payment</button>
            )}
          </div>

          {activePage === "Dashboard" && (
            <>
              <div className="metric-grid">
                <Metric label="Total ordered" value={formatCurrency(totalOrdered)} tone="blue" />
                <Metric label="Total invoiced" value={formatCurrency(totalInvoiced)} tone="purple" />
                <Metric label="Payments received" value={formatCurrency(totalPaid)} tone="green" />
                <Metric label="Balance due" value={formatCurrency(totalDue)} tone="orange" />
              </div>
              <div className="dashboard-grid">
                <div className="panel">
                  <PanelHeading title="Reconciliation snapshot" subtitle="Order-to-payment progression" />
                  <div className="flow">
                    <FlowStep label="Ordered" value={formatCurrency(totalOrdered)} />
                    <span>→</span>
                    <FlowStep label="Invoiced" value={formatCurrency(totalInvoiced)} />
                    <span>→</span>
                    <FlowStep label="Paid" value={formatCurrency(totalPaid)} />
                    <span>→</span>
                    <FlowStep label="Balance" value={formatCurrency(totalDue)} />
                  </div>
                </div>
                <div className="panel">
                  <PanelHeading title="Workflow health" subtitle="Current order statuses" />
                  <StatusBars orders={scopedOrders} />
                </div>
              </div>
              <div className="panel">
                <PanelHeading title="Recent orders" subtitle="Latest activity in this workspace" />
                <OrdersTable
                  orders={scopedOrders.slice(0, 5)}
                  currentUser={currentUser}
                  onApprove={approveOrder}
                  onCreateInvoice={createInvoice}
                />
              </div>
            </>
          )}

          {activePage === "Organizations" && isPlatformAdmin && (
            <div className="panel">
              <PanelHeading title="Customer organizations" subtitle="Tenant hierarchy and assigned administrators" />
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Organization</th><th>Code</th><th>Customer Admin</th><th>Phone</th><th>Status</th></tr></thead>
                  <tbody>
                    {visibleOrganizations.map(org => {
                      const admin = state.users.find(user => user.id === org.customerAdminId);
                      return (
                        <tr key={org.id}>
                          <td><strong>{org.name}</strong></td>
                          <td>{org.code}</td>
                          <td>{admin ? `${admin.name} · ${admin.email}` : "Not assigned"}</td>
                          <td>{org.phone || "—"}</td>
                          <td><StatusBadge value={org.status} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activePage === "Team" && currentUser.role === "customer_admin" && (
            <div className="panel">
              <PanelHeading title="Team permissions" subtitle="Granular actions assigned to each team member" />
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Member</th><th>Place orders</th><th>Create invoices</th><th>Approve invoices</th><th>Record payments</th></tr></thead>
                  <tbody>
                    {organizationUsers.filter(user => user.role === "team_member").map(user => (
                      <tr key={user.id}>
                        <td><strong>{user.name}</strong><small>{user.email}</small></td>
                        {[
                          ["canPlaceOrders", "Place orders"],
                          ["canCreateInvoices", "Create invoices"],
                          ["canApproveInvoices", "Approve invoices"],
                          ["canRecordPayments", "Record payments"],
                        ].map(([permission]) => (
                          <td key={permission}>
                            <label className="switch">
                              <input
                                type="checkbox"
                                checked={Boolean(user.permissions[permission])}
                                onChange={event => updatePermissions(user.id, permission, event.target.checked)}
                              />
                              <span></span>
                            </label>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activePage === "Orders" && (
            <div className="panel">
              <PanelHeading title="Order management" subtitle="Pending → Approved → Invoiced" />
              <OrdersTable
                orders={scopedOrders}
                currentUser={currentUser}
                onApprove={approveOrder}
                onCreateInvoice={createInvoice}
              />
            </div>
          )}

          {activePage === "Invoices" && (
            <div className="panel">
              <PanelHeading title="Invoices" subtitle="Itemized invoices generated from approved orders" />
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Invoice</th><th>Organization</th><th>Order</th><th>Amount</th><th>Created by</th><th>Status</th><th>Action</th></tr></thead>
                  <tbody>
                    {scopedInvoices.map(invoice => (
                      <tr key={invoice.id}>
                        <td><strong>{invoice.id}</strong></td>
                        <td>{state.organizations.find(org => org.id === invoice.orgId)?.name}</td>
                        <td>{invoice.orderId}</td>
                        <td>{formatCurrency(invoice.amount)}</td>
                        <td>{invoice.createdByName}</td>
                        <td><StatusBadge value={invoice.status} /></td>
                        <td>
                          {invoice.status === "Draft" && can(currentUser, "canApproveInvoices") ? (
                            <button className="table-action" onClick={() => approveInvoice(invoice.id)}>Approve</button>
                          ) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activePage === "Payments" && (
            <div className="panel">
              <PanelHeading title="Manual payments" subtitle="UPI, NEFT, cheque, and cash entries" />
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Payment</th><th>Invoice</th><th>Mode</th><th>Reference</th><th>Amount</th><th>Date</th><th>Recorded by</th></tr></thead>
                  <tbody>
                    {scopedPayments.map(payment => (
                      <tr key={payment.id}>
                        <td><strong>{payment.id}</strong></td>
                        <td>{payment.invoiceId}</td>
                        <td>{payment.mode}</td>
                        <td>{payment.reference}</td>
                        <td>{formatCurrency(payment.amount)}</td>
                        <td>{formatDate(payment.date)}</td>
                        <td>{payment.recordedByName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activePage === "Reconciliation" && (
            <>
              <div className="filter-panel">
                <input
                  placeholder="Search order, organization, invoice, or user..."
                  value={filters.search}
                  onChange={event => setFilters({ ...filters, search: event.target.value })}
                />
                {isPlatformAdmin && (
                  <select value={filters.orgId} onChange={event => setFilters({ ...filters, orgId: event.target.value })}>
                    <option value="all">All organizations</option>
                    {state.organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
                  </select>
                )}
                <select value={filters.status} onChange={event => setFilters({ ...filters, status: event.target.value })}>
                  <option value="all">All statuses</option>
                  <option>Pending</option>
                  <option>Approved</option>
                  <option>Invoiced</option>
                </select>
                <select value={filters.user} onChange={event => setFilters({ ...filters, user: event.target.value })}>
                  <option value="all">All users</option>
                  {[...new Set(ledgerRows.map(row => row.placedBy))].map(name => <option key={name}>{name}</option>)}
                </select>
                <input type="date" value={filters.from} onChange={event => setFilters({ ...filters, from: event.target.value })} />
                <input type="date" value={filters.to} onChange={event => setFilters({ ...filters, to: event.target.value })} />
                <button className="secondary-button" onClick={exportLedger}>↓ Export CSV</button>
              </div>
              <div className="panel">
                <PanelHeading title="Reconciliation ledger" subtitle="Ordered → Invoiced → Paid → Balance due" />
                <div className="table-scroll">
                  <table>
                    <thead><tr><th>Order</th><th>Organization</th><th>Status</th><th>Placed by</th><th>Ordered</th><th>Invoiced</th><th>Paid</th><th>Balance due</th></tr></thead>
                    <tbody>
                      {filteredLedger.map(row => (
                        <tr key={row.orderId}>
                          <td><strong>{row.orderId}</strong><small>{formatDate(row.date)}</small></td>
                          <td>{row.organization}</td>
                          <td><StatusBadge value={row.status} /></td>
                          <td>{row.placedBy}</td>
                          <td>{formatCurrency(row.ordered)}</td>
                          <td>{formatCurrency(row.invoiced)}</td>
                          <td>{formatCurrency(row.paid)}</td>
                          <td><strong className={row.balanceDue ? "due" : "settled"}>{formatCurrency(row.balanceDue)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {activePage === "Notifications" && (
            <div className="panel">
              <PanelHeading title="WhatsApp notifications" subtitle="Meta Cloud API-ready simulator with delivery status" />
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Type</th><th>Recipient</th><th>Message</th><th>Status</th><th>Time</th></tr></thead>
                  <tbody>
                    {state.notifications
                      .filter(item => isPlatformAdmin || item.orgId === currentUser.orgId)
                      .map(item => (
                        <tr key={item.id}>
                          <td><strong>{item.type}</strong></td>
                          <td>{item.recipient || "No recipient"}</td>
                          <td>{item.message}</td>
                          <td><StatusBadge value={item.status} /></td>
                          <td>{formatDate(item.createdAt, true)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activePage === "Audit" && (
            <div className="panel">
              <PanelHeading title="Activity & audit log" subtitle="Permission changes, orders, invoices, and payments" />
              <div className="timeline">
                {state.audit
                  .filter(item => isPlatformAdmin || item.orgId === currentUser.orgId)
                  .map(item => (
                    <div className="timeline-item" key={item.id}>
                      <div className="timeline-dot"></div>
                      <div>
                        <strong>{item.action}</strong>
                        <p>{item.details}</p>
                        <span>{item.actor} · {formatDate(item.createdAt, true)}</span>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </section>
      </main>

      {modal && (
        <div className="modal-backdrop" onMouseDown={() => setModal(null)}>
          <div className="modal" onMouseDown={event => event.stopPropagation()}>
            <div className="modal-heading">
              <div>
                <p className="eyebrow">FUELON WORKSPACE</p>
                <h2>{modal === "organization" ? "Create customer organization" : modal === "team" ? "Add team member" : modal === "order" ? "Create new order" : "Record payment"}</h2>
              </div>
              <button onClick={() => setModal(null)}>×</button>
            </div>

            {modal === "organization" && (
              <form onSubmit={createOrganization}>
                <div className="form-grid">
                  <Field label="Organization name"><input required value={organizationForm.name} onChange={event => setOrganizationForm({ ...organizationForm, name: event.target.value })} /></Field>
                  <Field label="Organization code"><input required value={organizationForm.code} onChange={event => setOrganizationForm({ ...organizationForm, code: event.target.value })} /></Field>
                  <Field label="Customer Admin name"><input required value={organizationForm.adminName} onChange={event => setOrganizationForm({ ...organizationForm, adminName: event.target.value })} /></Field>
                  <Field label="Customer Admin email"><input required type="email" value={organizationForm.adminEmail} onChange={event => setOrganizationForm({ ...organizationForm, adminEmail: event.target.value })} /></Field>
                  <Field label="Temporary password"><input required value={organizationForm.adminPassword} onChange={event => setOrganizationForm({ ...organizationForm, adminPassword: event.target.value })} /></Field>
                  <Field label="WhatsApp number"><input required value={organizationForm.phone} onChange={event => setOrganizationForm({ ...organizationForm, phone: event.target.value })} /></Field>
                </div>
                <ModalActions onCancel={() => setModal(null)} submit="Create organization" />
              </form>
            )}

            {modal === "team" && (
              <form onSubmit={createTeamMember}>
                <div className="form-grid">
                  <Field label="Member name"><input required value={teamForm.name} onChange={event => setTeamForm({ ...teamForm, name: event.target.value })} /></Field>
                  <Field label="Email"><input required type="email" value={teamForm.email} onChange={event => setTeamForm({ ...teamForm, email: event.target.value })} /></Field>
                  <Field label="Temporary password"><input required value={teamForm.password} onChange={event => setTeamForm({ ...teamForm, password: event.target.value })} /></Field>
                </div>
                <div className="permission-box">
                  <strong>Granular permissions</strong>
                  {[
                    ["canPlaceOrders", "Place orders"],
                    ["canCreateInvoices", "Create invoices"],
                    ["canApproveInvoices", "Approve invoices"],
                    ["canRecordPayments", "Record payments"],
                  ].map(([key, label]) => (
                    <label key={key}>
                      <input type="checkbox" checked={teamForm[key]} onChange={event => setTeamForm({ ...teamForm, [key]: event.target.checked })} />
                      {label}
                    </label>
                  ))}
                </div>
                <ModalActions onCancel={() => setModal(null)} submit="Add member" />
              </form>
            )}

            {modal === "order" && (
              <form onSubmit={createOrder}>
                {isPlatformAdmin && (
                  <Field label="Organization">
                    <select required value={orderForm.orgId} onChange={event => setOrderForm({ ...orderForm, orgId: event.target.value })}>
                      <option value="">Select organization</option>
                      {state.organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
                    </select>
                  </Field>
                )}
                <div className="items-editor">
                  {orderForm.items.map((item, index) => (
                    <div className="item-row" key={index}>
                      <Field label="Item"><input required value={item.name} onChange={event => updateOrderItem(index, "name", event.target.value, orderForm, setOrderForm)} /></Field>
                      <Field label="Qty"><input required min="1" type="number" value={item.quantity} onChange={event => updateOrderItem(index, "quantity", Number(event.target.value), orderForm, setOrderForm)} /></Field>
                      <Field label="Unit price"><input required min="1" type="number" value={item.unitPrice} onChange={event => updateOrderItem(index, "unitPrice", Number(event.target.value), orderForm, setOrderForm)} /></Field>
                      <button type="button" onClick={() => setOrderForm({ ...orderForm, items: orderForm.items.filter((_, itemIndex) => itemIndex !== index) })}>×</button>
                    </div>
                  ))}
                </div>
                <button type="button" className="secondary-button" onClick={() => setOrderForm({ ...orderForm, items: [...orderForm.items, { ...EMPTY_ORDER_ITEM }] })}>+ Add item</button>
                <div className="order-total">Order total <strong>{formatCurrency(getOrderAmount({ items: orderForm.items }))}</strong></div>
                <ModalActions onCancel={() => setModal(null)} submit="Place order" />
              </form>
            )}

            {modal === "payment" && (
              <form onSubmit={recordPayment}>
                <Field label="Approved invoice">
                  <select required value={paymentForm.invoiceId} onChange={event => setPaymentForm({ ...paymentForm, invoiceId: event.target.value })}>
                    <option value="">Select invoice</option>
                    {scopedInvoices.filter(invoice => invoice.status === "Approved").map(invoice => <option key={invoice.id} value={invoice.id}>{invoice.id} · {formatCurrency(invoice.amount)}</option>)}
                  </select>
                </Field>
                <div className="form-grid">
                  <Field label="Payment mode"><select value={paymentForm.mode} onChange={event => setPaymentForm({ ...paymentForm, mode: event.target.value })}><option>UPI</option><option>NEFT</option><option>Cheque</option><option>Cash</option></select></Field>
                  <Field label="Reference / UTR"><input required value={paymentForm.reference} onChange={event => setPaymentForm({ ...paymentForm, reference: event.target.value })} /></Field>
                  <Field label="Amount"><input required min="1" type="number" value={paymentForm.amount} onChange={event => setPaymentForm({ ...paymentForm, amount: event.target.value })} /></Field>
                  <Field label="Payment date"><input required type="date" value={paymentForm.date} onChange={event => setPaymentForm({ ...paymentForm, date: event.target.value })} /></Field>
                </div>
                <ModalActions onCancel={() => setModal(null)} submit="Record payment" />
              </form>
            )}
          </div>
        </div>
      )}

      {feedback && <div className="toast">{feedback}</div>}
    </div>
  );
}

function updateOrderItem(index, key, value, form, setForm) {
  setForm({
    ...form,
    items: form.items.map((item, itemIndex) =>
      itemIndex === index ? { ...item, [key]: value } : item
    ),
  });
}

function Metric({ label, value, tone }) {
  return (
    <div className={`metric ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function PanelHeading({ title, subtitle }) {
  return (
    <div className="panel-heading">
      <div><h2>{title}</h2><p>{subtitle}</p></div>
    </div>
  );
}

function FlowStep({ label, value }) {
  return <div><span>{label}</span><strong>{value}</strong></div>;
}

function StatusBars({ orders }) {
  const statuses = ["Pending", "Approved", "Invoiced"];
  return (
    <div className="status-bars">
      {statuses.map(status => {
        const count = orders.filter(order => order.status === status).length;
        const width = orders.length ? `${Math.max(8, (count / orders.length) * 100)}%` : "0";
        return (
          <div key={status}>
            <span>{status} <strong>{count}</strong></span>
            <div><i className={status.toLowerCase()} style={{ width }}></i></div>
          </div>
        );
      })}
    </div>
  );
}

function StatusBadge({ value }) {
  return <span className={`status-badge ${String(value).toLowerCase().replaceAll(" ", "-")}`}>{value}</span>;
}

function OrdersTable({ orders, currentUser, onApprove, onCreateInvoice }) {
  return (
    <div className="table-scroll">
      <table>
        <thead><tr><th>Order</th><th>Organization</th><th>Placed by</th><th>Items</th><th>Amount</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>
          {orders.map(order => (
            <tr key={order.id}>
              <td><strong>{order.id}</strong><small>{formatDate(order.createdAt, true)}</small></td>
              <td>{order.orgId}</td>
              <td>{order.placedByName}</td>
              <td>{order.items.map(item => `${item.quantity} × ${item.name}`).join(", ")}</td>
              <td>{formatCurrency(order.amount)}</td>
              <td><StatusBadge value={order.status} /></td>
              <td>
                {order.status === "Pending" && can(currentUser, "canApproveOrders") ? (
                  <button className="table-action" onClick={() => onApprove(order.id)}>Approve</button>
                ) : order.status === "Approved" && can(currentUser, "canCreateInvoices") ? (
                  <button className="table-action" onClick={() => onCreateInvoice(order.id)}>Create invoice</button>
                ) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function ModalActions({ onCancel, submit }) {
  return (
    <div className="modal-actions">
      <button type="button" className="secondary-button" onClick={onCancel}>Cancel</button>
      <button type="submit" className="primary-button">{submit}</button>
    </div>
  );
}

export default App;
