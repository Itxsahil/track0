/*
 * The time zones a team can pick, with their current UTC offsets, for the
 * time-zone picker. Browsers list some zones under old names (Chrome says
 * Asia/Calcutta); these show and save under today's name.
 */

const RENAMED = new Map([
  ["Asia/Calcutta", "Asia/Kolkata"],
  ["Asia/Dacca", "Asia/Dhaka"],
  ["Asia/Katmandu", "Asia/Kathmandu"],
  ["Asia/Rangoon", "Asia/Yangon"],
  ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
  ["Atlantic/Faeroe", "Atlantic/Faroe"],
  ["America/Godthab", "America/Nuuk"],
  ["Europe/Kiev", "Europe/Kyiv"],
  ["Pacific/Ponape", "Pacific/Pohnpei"],
  ["Pacific/Truk", "Pacific/Chuuk"],
]);

/** Today's name for a zone: "Asia/Calcutta" → "Asia/Kolkata". */
export function currentZoneName(zone: string): string {
  return RENAMED.get(zone) ?? zone;
}

export interface TimeZoneOption {
  /** "Kolkata", "Buenos Aires". */
  city: string;
  /** The IANA name that's saved, such as "Asia/Kolkata". */
  id: string;
  /** "UTC+05:30". */
  offset: string;
  /** Minutes ahead of UTC right now (daylight saving included). */
  offsetMinutes: number;
  /** "Asia", "America"; empty for UTC. */
  region: string;
}

const SPACES = /\s+/u;

function offsetMinutesOf(zone: string, now: Date): number {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longOffset",
  })
    .formatToParts(now)
    .find((part) => part.type === "timeZoneName")?.value;
  // "GMT+05:30", "GMT-3" or plain "GMT".
  const offset = name?.replace("GMT", "") ?? "";
  if (!offset) {
    return 0;
  }
  const [hours = "0", minutes = "0"] = offset.slice(1).split(":");
  const total = Number(hours) * 60 + Number(minutes);
  return offset.startsWith("-") ? -total : total;
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? "−" : "+";
  const abs = Math.abs(minutes);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function timeZoneOption(zone: string, now = new Date()): TimeZoneOption {
  const id = currentZoneName(zone);
  const parts = id.split("/");
  const minutes = offsetMinutesOf(id, now);
  return {
    id,
    city: (parts.at(-1) ?? id).replaceAll("_", " "),
    region: parts.length > 1 ? (parts[0] ?? "") : "",
    offsetMinutes: minutes,
    offset: formatOffset(minutes),
  };
}

/** Every zone this browser knows, by offset and then city. */
export function listTimeZones(now = new Date()): TimeZoneOption[] {
  const ids = new Set(
    ["UTC", ...Intl.supportedValuesOf("timeZone")].map(currentZoneName)
  );
  return [...ids]
    .map((id) => timeZoneOption(id, now))
    .sort(
      (a, b) =>
        a.offsetMinutes - b.offsetMinutes || a.city.localeCompare(b.city)
    );
}

/**
 * Whether a zone matches what's typed: its city, region or name, or its
 * offset written any common way ("+5:30", "+05:30", "utc+5").
 */
export function matchesTimeZone(option: TimeZoneOption, query: string) {
  const typed = query.trim().toLowerCase().replaceAll("−", "-");
  if (!typed) {
    return true;
  }
  const hours = Math.trunc(option.offsetMinutes / 60);
  const minutes = Math.abs(option.offsetMinutes % 60);
  const sign = option.offsetMinutes < 0 ? "-" : "+";
  const short = `${sign}${Math.abs(hours)}${minutes ? `:${minutes}` : ""}`;
  const haystack = [
    option.city,
    option.region,
    option.id.replaceAll("_", " "),
    option.offset.replaceAll("−", "-"),
    short,
    `utc${short}`,
    `gmt${short}`,
  ]
    .join(" ")
    .toLowerCase();
  return typed.split(SPACES).every((word) => haystack.includes(word));
}
