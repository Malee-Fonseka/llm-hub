import type { ReactNode } from "react";
import { EmptyState, LoadFailed, Loading } from "@/components/status";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { errorMessage } from "@/lib/api";

export interface ChartTable {
  readonly head: readonly string[];
  /** The first cell names the row. */
  readonly rows: readonly (readonly string[])[];
}

/** The part of a query a chart card needs. */
export interface ChartQuery<T> {
  readonly data: T | undefined;
  readonly error: Error | null;
  readonly refetch: () => unknown;
}

/** A chart with its title, its states, and the same numbers as a table. */
export function ChartCard<T>({
  title,
  description,
  query,
  isEmpty,
  emptyText,
  table,
  children,
}: {
  title: string;
  description: string;
  query: ChartQuery<T>;
  isEmpty: (data: T) => boolean;
  emptyText: string;
  table: (data: T) => ChartTable;
  children: (data: T) => ReactNode;
}) {
  const { data, error } = query;
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          <h3>{title}</h3>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex min-h-64 flex-col gap-4">
        {error !== null ? (
          <LoadFailed message={errorMessage(error)} onRetry={() => void query.refetch()} />
        ) : data === undefined ? (
          <Loading />
        ) : isEmpty(data) ? (
          <EmptyState>{emptyText}</EmptyState>
        ) : (
          <>
            {children(data)}
            <Numbers title={title} table={table(data)} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Numbers({ title, table }: { title: string; table: ChartTable }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer py-1 text-muted-foreground">Show as a table</summary>
      <div className="mt-1 max-h-64 overflow-y-auto">
        <Table aria-label={title}>
          <TableHeader>
            <TableRow>
              {table.head.map((name, i) => (
                <TableHead key={name} className={i === 0 ? undefined : "text-right"}>
                  {name}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {table.rows.map(([name, ...values]) => (
              <TableRow key={name}>
                <TableCell>{name}</TableCell>
                {values.map((value, i) => (
                  <TableCell key={table.head[i + 1]} className="text-right tabular-nums">
                    {value}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </details>
  );
}
