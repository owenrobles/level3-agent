// Server-only: talks to Supabase with the service role key, which bypasses
// Row Level Security. Never import this from a Client Component or any code
// that ships to the browser.
if (typeof window !== "undefined") {
  throw new Error("lib/db.ts must not be imported in browser code.");
}

import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseServiceRoleKey) {
  throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
}

// Exported so scripts (e.g. scripts/seed.ts) can use the same server-side
// client. Still never import this file from browser code.
export const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
  auth: { persistSession: false },
});

export type SlotType = "eye exam" | "contact lens fitting";

export type AvailableSlot = {
  id: string;
  date: string;
  time: string;
  type: SlotType;
};

export type Booking = AvailableSlot & {
  customerName: string;
  phone: string;
  bookedAt: string;
};

// An error whose message is safe to pass on to the model.
export class DbError extends Error {}

function splitStartsAt(startsAt: string): { date: string; time: string } {
  const iso = new Date(startsAt).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

export async function listAvailableSlots(date: string, type: SlotType): Promise<AvailableSlot[]> {
  const dayStart = `${date}T00:00:00.000Z`;
  const dayEnd = `${date}T23:59:59.999Z`;

  const { data, error } = await supabase
    .from("slots")
    .select("id, starts_at, type")
    .eq("type", type)
    .eq("is_booked", false)
    .gte("starts_at", dayStart)
    .lte("starts_at", dayEnd)
    .order("starts_at", { ascending: true });

  if (error) throw new DbError("Availability could not be checked.", { cause: error });

  return data.map((row) => ({
    id: row.id,
    type: row.type as SlotType,
    ...splitStartsAt(row.starts_at),
  }));
}

type BookingRow = {
  id: string;
  slot_id: string;
  customer_name: string;
  phone: string;
  created_at: string;
};

export async function bookSlot(
  slotId: string,
  customerName: string,
  phone: string,
): Promise<Booking> {
  const { data, error } = (await supabase
    .rpc("book_slot", {
      p_slot_id: slotId,
      p_customer_name: customerName,
      p_phone: phone,
    })
    .single()) as { data: BookingRow | null; error: { message: string } | null };

  if (error) {
    if (error.message.includes("slot_unavailable")) {
      throw new DbError("That slot is not available.");
    }
    throw new DbError("The booking could not be made.", { cause: error });
  }
  if (!data) throw new DbError("The booking could not be made.");

  const { data: slot, error: slotError } = await supabase
    .from("slots")
    .select("starts_at, type")
    .eq("id", slotId)
    .single();

  if (slotError) throw new DbError("The booking could not be made.", { cause: slotError });

  return {
    id: slotId,
    type: slot.type as SlotType,
    ...splitStartsAt(slot.starts_at),
    customerName: data.customer_name,
    phone: data.phone,
    bookedAt: data.created_at,
  };
}
