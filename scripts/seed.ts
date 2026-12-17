import { supabase } from "@/lib/db";

// Fictional data only. The time/type pattern for each weekday is copied from
// data/slots.json (which encodes the clinic's real opening hours: closed
// Sunday, shorter Saturday, late night Thursday). We generate rows for the
// next 14 days from today so the seed always produces bookable future slots,
// whenever it's run.
const DAYS_AHEAD = 14;

type SlotTemplate = { time: string; type: "eye exam" | "contact lens fitting" };

// 0 = Sunday ... 6 = Saturday. Sunday has no template: the clinic is closed.
const WEEKDAY_TEMPLATES: Record<number, SlotTemplate[]> = {
  1: [
    { time: "09:00", type: "eye exam" },
    { time: "10:30", type: "contact lens fitting" },
    { time: "11:30", type: "eye exam" },
    { time: "14:00", type: "eye exam" },
    { time: "15:30", type: "contact lens fitting" },
    { time: "17:00", type: "eye exam" },
  ],
  2: [
    { time: "09:00", type: "contact lens fitting" },
    { time: "11:30", type: "eye exam" },
    { time: "14:00", type: "contact lens fitting" },
    { time: "15:30", type: "eye exam" },
    { time: "17:00", type: "eye exam" },
  ],
  3: [
    { time: "09:00", type: "eye exam" },
    { time: "11:30", type: "contact lens fitting" },
    { time: "14:00", type: "eye exam" },
    { time: "15:30", type: "eye exam" },
    { time: "17:00", type: "contact lens fitting" },
  ],
  4: [
    { time: "09:00", type: "eye exam" },
    { time: "10:30", type: "contact lens fitting" },
    { time: "11:30", type: "eye exam" },
    { time: "14:00", type: "eye exam" },
    { time: "15:30", type: "contact lens fitting" },
    { time: "17:00", type: "eye exam" },
    { time: "18:00", type: "eye exam" },
    { time: "19:00", type: "contact lens fitting" },
  ],
  5: [
    { time: "09:00", type: "eye exam" },
    { time: "10:30", type: "contact lens fitting" },
    { time: "11:30", type: "eye exam" },
    { time: "14:00", type: "eye exam" },
    { time: "15:30", type: "contact lens fitting" },
    { time: "17:00", type: "eye exam" },
  ],
  6: [
    { time: "09:00", type: "contact lens fitting" },
    { time: "10:30", type: "eye exam" },
    { time: "11:30", type: "eye exam" },
    { time: "13:30", type: "contact lens fitting" },
    { time: "15:00", type: "eye exam" },
  ],
};

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function main() {
  const rows: { id: string; starts_at: string; type: string; is_booked: boolean }[] = [];

  const today = new Date();
  for (let i = 0; i < DAYS_AHEAD; i++) {
    const day = new Date(today);
    day.setUTCDate(today.getUTCDate() + i);
    const date = dateKey(day);
    const template = WEEKDAY_TEMPLATES[day.getUTCDay()] ?? [];

    for (const { time, type } of template) {
      rows.push({
        id: `slot-${date}-${time.replace(":", "")}`,
        starts_at: `${date}T${time}:00.000Z`,
        type,
        is_booked: false,
      });
    }
  }

  // ignoreDuplicates means a slot that already exists (e.g. already booked)
  // is left untouched instead of being reset to free.
  const { error, count } = await supabase
    .from("slots")
    .upsert(rows, { onConflict: "id", ignoreDuplicates: true, count: "exact" });

  if (error) throw error;

  console.log(`Seeded ${rows.length} slots for the next ${DAYS_AHEAD} days (${count ?? 0} new).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
