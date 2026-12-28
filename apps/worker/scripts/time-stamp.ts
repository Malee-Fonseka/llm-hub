/** `2026-12-21-143205` in this machine's own time, so that names sort by age. */
export function timeStamp(now: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = [String(now.getFullYear()), two(now.getMonth() + 1), two(now.getDate())].join("-");
  return `${day}-${[now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join("")}`;
}
