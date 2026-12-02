// dateStyle/timeStyle can't be combined with timeZoneName, so spell the fields out.
const FIELDS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
};

/** Every displayed time carries a time zone: the viewer's local zone, labelled. */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "No date listed";
  return new Intl.DateTimeFormat(undefined, FIELDS).format(new Date(iso));
}

export function formatUtc(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", { ...FIELDS, timeZone: "UTC" }).format(new Date(iso));
}
