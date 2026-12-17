-- ClearView Optical booking schema.
-- Row Level Security is enabled on both tables with no policies, so only
-- requests using the service role key (which bypasses RLS) can read or
-- write them. Anon/public keys get nothing.

create extension if not exists pgcrypto;

create table if not exists slots (
  id text primary key,
  starts_at timestamptz not null,
  type text not null check (type in ('eye exam', 'contact lens fitting')),
  is_booked boolean not null default false
);

create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  slot_id text not null references slots (id),
  customer_name text not null,
  phone text not null,
  created_at timestamptz not null default now()
);

alter table slots enable row level security;
alter table bookings enable row level security;

-- No policies are created: with RLS on and zero policies, every role except
-- the service role (which bypasses RLS entirely) is denied all access.

-- Books one slot atomically: the UPDATE only succeeds if the slot is still
-- free, and the INSERT only happens if that UPDATE affected a row. Running
-- both statements inside a single function call means no other request can
-- see or act on the slot in between, so two customers can never win the
-- same slot.
create or replace function book_slot(
  p_slot_id text,
  p_customer_name text,
  p_phone text
)
returns bookings
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated_id text;
  v_booking bookings;
begin
  update slots
  set is_booked = true
  where id = p_slot_id and is_booked = false
  returning id into v_updated_id;

  if v_updated_id is null then
    raise exception 'slot_unavailable' using errcode = 'P0001';
  end if;

  insert into bookings (slot_id, customer_name, phone)
  values (p_slot_id, p_customer_name, p_phone)
  returning * into v_booking;

  return v_booking;
end;
$$;
