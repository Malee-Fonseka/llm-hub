import { useEffect } from "react";
import { Outlet, useLocation, useMatches } from "react-router";
import { focusContentIfLost } from "@/lib/focus";

const APP = "llm-hub";

/** A route's `handle` with the title of its page. */
export const titled = (title: string) => ({ handle: { title } });

const titleOf = (handle: unknown): string | undefined =>
  typeof handle === "object" &&
  handle !== null &&
  "title" in handle &&
  typeof handle.title === "string"
    ? handle.title
    : undefined;

/** Around every page: the browser tab's title, and the focus after a page change. */
export function Root() {
  const title = useMatches()
    .map((match) => titleOf(match.handle))
    .findLast((found) => found !== undefined);
  useEffect(() => {
    document.title = title === undefined ? APP : `${title} · ${APP}`;
  }, [title]);

  const { key } = useLocation();
  useEffect(focusContentIfLost, [key]);

  return <Outlet />;
}
