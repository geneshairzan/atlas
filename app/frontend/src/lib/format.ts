/** Date helpers shared by the dashboard screens. */

const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/**
 * Format a timestamp for display. Raw SQL aggregates can arrive as unparsed
 * timestamp strings (drizzle replaces postgres.js date parsers), and Intl.format
 * throws "Invalid time value" for those, so coerce and check first.
 */
export const formatDateTime = (d: Date | string | null) => {
  if (!d) return "—";
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return `${dateTime.format(date)} UTC`;
};
