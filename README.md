# FuelON B2B Portal

A role-based multi-tenant order and payment reconciliation portal built with React and Vite.

## Included workflows

- Platform Admin creates organizations and assigns Customer Admins.
- Customer Admin creates team members and controls granular permissions.
- Team Members only see permitted actions.
- Orders move through Pending → Approved → Invoiced.
- Approved orders generate itemized Draft invoices, which can then be approved.
- Manual UPI, NEFT, cheque, and cash payments support partial reconciliation.
- Search, organization/status/user/date filters, and CSV ledger export.
- WhatsApp notifications are logged through a simulator, ready to replace with Meta Cloud API.
- Audit timeline records permission, order, invoice, and payment actions.

## Run locally

```powershell
npm install
npm run dev
```

## Validation

```powershell
npm test
npm run lint
npm run build
```

## Demo accounts

- Platform Admin: `platform@fuelon.in` / `admin123`
- Customer Admin: `admin@acme.com` / `admin123`
- Team Member: `buyer@acme.com` / `member123`

The demo persists browser state in `localStorage`. Reset demo data from the top-right control. This frontend prototype intentionally uses a simulator for WhatsApp and is not production authentication; connect the UI to a server-side identity provider and database for deployment.
