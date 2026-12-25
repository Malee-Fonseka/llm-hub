import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { EmptyState, ErrorMessage, LoadFailed, Loading } from "@/components/status";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { errorMessage } from "@/lib/api";
import { formatClock } from "@/lib/format";
import { groupByDay } from "@/lib/logs";

export interface Column {
  readonly name: string;
  readonly align?: "right";
}

/** A log as a table with a heading for each day, that grows with "Load more". */
export function PagedLog<T extends { readonly id: string; readonly at: number }>({
  label,
  columns,
  query,
  emptyText,
  children,
}: {
  label: string;
  columns: readonly Column[];
  query: UseInfiniteQueryResult<InfiniteData<{ items: T[] }>>;
  emptyText: string;
  /** One table row per entry. */
  children: (entry: T) => ReactNode;
}) {
  if (query.data === undefined) {
    return query.isError ? (
      <LoadFailed message={errorMessage(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <Loading />
    );
  }
  const entries = query.data.pages.flatMap((page) => page.items);
  if (entries.length === 0) return <EmptyState>{emptyText}</EmptyState>;
  return (
    <div className="flex flex-col gap-4">
      <Table aria-label={label}>
        <TableHeader>
          <TableRow>
            {columns.map(({ name, align }) => (
              <TableHead key={name} className={align === "right" ? "text-right" : undefined}>
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        {groupByDay(entries, query.dataUpdatedAt).map((day) => (
          <TableBody key={day.label}>
            <TableRow>
              <th
                scope="rowgroup"
                colSpan={columns.length}
                className="bg-muted/50 px-2 py-1.5 text-left text-xs font-medium"
              >
                {day.label}
              </th>
            </TableRow>
            {day.entries.map(children)}
          </TableBody>
        ))}
      </Table>
      {query.isError ? <ErrorMessage>{errorMessage(query.error)}</ErrorMessage> : null}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          className="self-center"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? "Loading…" : "Load more"}
        </Button>
      ) : null}
    </div>
  );
}

/** A row that opens its details. The time is a button, for the keyboard and screen readers. */
export function LogRow({
  at,
  onOpen,
  children,
}: {
  at: number;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <TableRow
      className="cursor-pointer hover:bg-muted/50"
      onClick={(event) => {
        const button = event.currentTarget.querySelector("button");
        const onButton = event.target instanceof Node && button?.contains(event.target);
        // The mouse may only have marked some text to copy it.
        if (!onButton && window.getSelection()?.isCollapsed === false) return;
        button?.focus(); // the dialog gives the focus back to it
        onOpen();
      }}
    >
      <TableCell className="whitespace-nowrap">
        <button
          type="button"
          aria-haspopup="dialog"
          className="cursor-pointer rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {formatClock(at)}
          <span className="sr-only">, details</span>
        </button>
      </TableCell>
      {children}
    </TableRow>
  );
}
