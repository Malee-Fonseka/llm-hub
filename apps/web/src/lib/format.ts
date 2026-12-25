// Times and numbers in the owner's own locale and time zone.

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export const formatDateTime = (at: number): string => dateTime.format(at);
export const formatDate = (at: number): string => date.format(at);
export const formatLastUsed = (at: number | null): string =>
  at === null ? "Never" : formatDateTime(at);
export const formatCount = (n: number): string => n.toLocaleString();
export const formatSize = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
/** With seconds, for the logs. */
export const formatTimestamp = (at: number): string => timestamp.format(at);
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });
/** Only the time, with seconds. */
export const formatClock = (at: number): string => clock.format(at);

/** GPU memory, which `nvidia-smi` reports in MiB. */
export const formatMemory = (mb: number): string => `${(mb / 1024).toFixed(1)} GB`;

const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
export const formatTime = (at: number): string => time.format(at);

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
/** A `YYYY-MM-DD` day, which already is in the owner's time zone. */
export const formatDay = (key: string): string => {
  const at = Date.parse(`${key}T00:00:00Z`);
  return Number.isNaN(at) ? key : day.format(at);
};
