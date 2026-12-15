create extension if not exists pgcrypto;

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null unique,
  customer_admin_id uuid references auth.users(id),
  phone text,
  status text not null default 'Active',
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text not null,
  role text not null default 'team_member'
    check (role in ('platform_admin', 'customer_admin', 'team_member')),
  organization_id uuid references public.organizations(id),
  permissions jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  placed_by uuid not null references auth.users(id),
  placed_by_name text not null,
  amount numeric(14,2) not null check (amount > 0),
  status text not null default 'Pending'
    check (status in ('Pending', 'Approved', 'Invoiced')),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  name text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price > 0)
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  order_id uuid not null unique references public.orders(id),
  created_by uuid not null references auth.users(id),
  created_by_name text not null,
  amount numeric(14,2) not null check (amount > 0),
  status text not null default 'Draft'
    check (status in ('Draft', 'Approved')),
  created_at timestamptz not null default now()
);

create table public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  name text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price > 0)
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  invoice_id uuid not null references public.invoices(id),
  mode text not null check (mode in ('UPI', 'NEFT', 'Cheque', 'Cash')),
  reference text not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_date date not null,
  recorded_by uuid not null references auth.users(id),
  recorded_by_name text not null,
  recorded_at timestamptz not null default now()
);

create table public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  type text not null,
  recipient text,
  message text not null,
  status text not null,
  created_at timestamptz not null default now()
);

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id),
  actor uuid references auth.users(id),
  actor_name text not null,
  action text not null,
  details text not null,
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, name, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
    coalesce(new.email, '')
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'platform_admin'
  );
$$;

create or replace function public.current_org_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select organization_id from public.profiles where id = auth.uid();
$$;

create or replace function public.has_permission(permission_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select permissions->>permission_name = 'true'
     from public.profiles
     where id = auth.uid()),
    false
  );
$$;

create or replace function public.create_customer_workspace(
  organization_name text,
  organization_code text,
  phone text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  organization_id uuid;
  profile_name text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select name into profile_name from public.profiles where id = auth.uid();

  insert into public.organizations (name, code, customer_admin_id, phone)
  values (organization_name, upper(organization_code), auth.uid(), phone)
  returning id into organization_id;

  update public.profiles
  set role = 'customer_admin',
      organization_id = organization_id,
      permissions = jsonb_build_object(
        'can_place_orders', true,
        'can_approve_orders', true,
        'can_create_invoices', true,
        'can_approve_invoices', true,
        'can_record_payments', true
      )
  where id = auth.uid();

  insert into public.audit_logs (
    organization_id, actor, actor_name, action, details
  ) values (
    organization_id,
    auth.uid(),
    profile_name,
    'Customer account created',
    organization_name || ' created a Customer Admin workspace.'
  );

  return organization_id;
end;
$$;

create or replace function public.create_order(
  organization_id uuid,
  items jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  order_id uuid;
  order_amount numeric(14,2);
  profile_name text;
begin
  if not public.is_platform_admin()
     and (public.current_org_id() <> organization_id or not public.has_permission('can_place_orders')) then
    raise exception 'Not permitted to place orders';
  end if;

  select name into profile_name from public.profiles where id = auth.uid();
  select coalesce(sum((item->>'quantity')::numeric * (item->>'unit_price')::numeric), 0)
  into order_amount
  from jsonb_array_elements(items) item;

  if order_amount <= 0 then
    raise exception 'Order amount must be positive';
  end if;

  insert into public.orders (
    organization_id, placed_by, placed_by_name, amount
  ) values (
    organization_id, auth.uid(), profile_name, order_amount
  ) returning id into order_id;

  insert into public.order_items (order_id, name, quantity, unit_price)
  select order_id,
         item->>'name',
         (item->>'quantity')::numeric,
         (item->>'unit_price')::numeric
  from jsonb_array_elements(items) item;

  insert into public.audit_logs (
    organization_id, actor, actor_name, action, details
  ) values (
    organization_id,
    auth.uid(),
    profile_name,
    'Order placed',
    'Order ' || order_id || ' for ₹' || order_amount || ' was placed.'
  );

  return order_id;
end;
$$;

create or replace function public.approve_order(order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.orders%rowtype;
  profile_name text;
begin
  select * into target from public.orders where id = order_id;
  if not found then raise exception 'Order not found'; end if;

  if not public.is_platform_admin()
     and (public.current_org_id() <> target.organization_id
          or not public.has_permission('can_approve_orders')) then
    raise exception 'Not permitted to approve orders';
  end if;

  if target.status <> 'Pending' then
    raise exception 'Only pending orders can be approved';
  end if;

  select name into profile_name from public.profiles where id = auth.uid();
  update public.orders
  set status = 'Approved', approved_by = auth.uid(), approved_at = now()
  where id = order_id;

  insert into public.audit_logs (
    organization_id, actor, actor_name, action, details
  ) values (
    target.organization_id, auth.uid(), profile_name,
    'Order approved', 'Order ' || order_id || ' was approved.'
  );
end;
$$;

create or replace function public.create_invoice(order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.orders%rowtype;
  invoice_id uuid;
  profile_name text;
begin
  select * into target from public.orders where id = order_id;
  if not found then raise exception 'Order not found'; end if;

  if not public.is_platform_admin()
     and (public.current_org_id() <> target.organization_id
          or not public.has_permission('can_create_invoices')) then
    raise exception 'Not permitted to create invoices';
  end if;

  if target.status <> 'Approved' then
    raise exception 'Only approved orders can be invoiced';
  end if;

  select name into profile_name from public.profiles where id = auth.uid();
  insert into public.invoices (
    organization_id, order_id, created_by, created_by_name, amount
  ) values (
    target.organization_id, order_id, auth.uid(), profile_name, target.amount
  ) returning id into invoice_id;

  insert into public.invoice_items (invoice_id, name, quantity, unit_price)
  select invoice_id, name, quantity, unit_price
  from public.order_items
  where order_id = target.id;

  update public.orders set status = 'Invoiced' where id = order_id;

  insert into public.audit_logs (
    organization_id, actor, actor_name, action, details
  ) values (
    target.organization_id, auth.uid(), profile_name,
    'Invoice created', 'Invoice ' || invoice_id || ' was created from order ' || order_id || '.'
  );

  return invoice_id;
end;
$$;

create or replace function public.approve_invoice(invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.invoices%rowtype;
  profile_name text;
begin
  select * into target from public.invoices where id = invoice_id;
  if not found then raise exception 'Invoice not found'; end if;

  if not public.is_platform_admin()
     and (public.current_org_id() <> target.organization_id
          or not public.has_permission('can_approve_invoices')) then
    raise exception 'Not permitted to approve invoices';
  end if;

  if target.status <> 'Draft' then
    raise exception 'Only draft invoices can be approved';
  end if;

  select name into profile_name from public.profiles where id = auth.uid();
  update public.invoices set status = 'Approved' where id = invoice_id;

  insert into public.audit_logs (
    organization_id, actor, actor_name, action, details
  ) values (
    target.organization_id, auth.uid(), profile_name,
    'Invoice approved', 'Invoice ' || invoice_id || ' was approved.'
  );
end;
$$;

create or replace function public.record_payment(
  invoice_id uuid,
  mode text,
  reference text,
  amount numeric,
  payment_date date
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.invoices%rowtype;
  paid numeric;
  payment_id uuid;
  profile_name text;
begin
  select * into target from public.invoices where id = invoice_id;
  if not found then raise exception 'Invoice not found'; end if;

  if not public.is_platform_admin()
     and (public.current_org_id() <> target.organization_id
          or not public.has_permission('can_record_payments')) then
    raise exception 'Not permitted to record payments';
  end if;

  if target.status <> 'Approved' then
    raise exception 'Only approved invoices can receive payments';
  end if;

  select coalesce(sum(payments.amount), 0)
  into paid
  from public.payments
  where payments.invoice_id = invoice_id;

  if amount <= 0 or amount > target.amount - paid then
    raise exception 'Payment exceeds the outstanding balance';
  end if;

  select name into profile_name from public.profiles where id = auth.uid();
  insert into public.payments (
    organization_id, invoice_id, mode, reference, amount,
    payment_date, recorded_by, recorded_by_name
  ) values (
    target.organization_id, invoice_id, mode, reference, amount,
    payment_date, auth.uid(), profile_name
  ) returning id into payment_id;

  insert into public.audit_logs (
    organization_id, actor, actor_name, action, details
  ) values (
    target.organization_id, auth.uid(), profile_name,
    'Payment recorded', 'Payment ' || payment_id || ' for ₹' || amount || ' was recorded.'
  );

  return payment_id;
end;
$$;

alter table public.organizations enable row level security;
alter table public.profiles enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;
alter table public.payments enable row level security;
alter table public.notification_logs enable row level security;
alter table public.audit_logs enable row level security;

create policy "organizations select" on public.organizations for select
using (public.is_platform_admin() or id = public.current_org_id());
create policy "organizations insert" on public.organizations for insert
with check (public.is_platform_admin());
create policy "organizations update" on public.organizations for update
using (public.is_platform_admin() or id = public.current_org_id());

create policy "profiles select" on public.profiles for select
using (
  public.is_platform_admin()
  or id = auth.uid()
  or (organization_id = public.current_org_id()
      and exists (select 1 from public.profiles admin
                  where admin.id = auth.uid()
                    and admin.role = 'customer_admin'))
);
create policy "profiles update" on public.profiles for update
using (
  id = auth.uid()
  or (public.is_platform_admin())
  or (organization_id = public.current_org_id()
      and exists (select 1 from public.profiles admin
                  where admin.id = auth.uid()
                    and admin.role = 'customer_admin'))
);

create policy "orders select" on public.orders for select
using (public.is_platform_admin() or organization_id = public.current_org_id());
create policy "orders insert" on public.orders for insert
with check (
  public.is_platform_admin()
  or (organization_id = public.current_org_id()
      and public.has_permission('can_place_orders'))
);
create policy "orders update" on public.orders for update
using (
  public.is_platform_admin()
  or (organization_id = public.current_org_id()
      and public.has_permission('can_approve_orders'))
);

create policy "order items select" on public.order_items for select
using (
  exists (
    select 1 from public.orders
    where orders.id = order_items.order_id
      and (public.is_platform_admin() or orders.organization_id = public.current_org_id())
  )
);

create policy "invoices select" on public.invoices for select
using (public.is_platform_admin() or organization_id = public.current_org_id());
create policy "invoices insert" on public.invoices for insert
with check (
  public.is_platform_admin()
  or (organization_id = public.current_org_id()
      and public.has_permission('can_create_invoices'))
);
create policy "invoices update" on public.invoices for update
using (
  public.is_platform_admin()
  or (organization_id = public.current_org_id()
      and public.has_permission('can_approve_invoices'))
);

create policy "invoice items select" on public.invoice_items for select
using (
  exists (
    select 1 from public.invoices
    where invoices.id = invoice_items.invoice_id
      and (public.is_platform_admin() or invoices.organization_id = public.current_org_id())
  )
);

create policy "payments select" on public.payments for select
using (public.is_platform_admin() or organization_id = public.current_org_id());
create policy "payments insert" on public.payments for insert
with check (
  public.is_platform_admin()
  or (organization_id = public.current_org_id()
      and public.has_permission('can_record_payments'))
);

create policy "notifications select" on public.notification_logs for select
using (public.is_platform_admin() or organization_id = public.current_org_id());
create policy "notifications insert" on public.notification_logs for insert
with check (public.is_platform_admin() or organization_id = public.current_org_id());

create policy "audit select" on public.audit_logs for select
using (public.is_platform_admin() or organization_id = public.current_org_id());
create policy "audit insert" on public.audit_logs for insert
with check (public.is_platform_admin() or organization_id = public.current_org_id());
