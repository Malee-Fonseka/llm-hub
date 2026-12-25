import { useState } from "react";
import { TableCell } from "@/components/ui/table";
import { useAuditLog } from "@/hooks/use-logs";
import { useApps } from "@/hooks/use-serving";
import { actionLabel, auditFacts, auditTarget, isFailure } from "@/lib/audit";
import { NONE } from "@/lib/dashboard";
import { appNames } from "@/lib/logs";
import type { AuditCategory, AuditEntry } from "@/lib/logs-api";
import { DetailsDialog } from "./details-dialog";
import { LogRow, PagedLog, type Column } from "./paged-log";

/** Logins, codes, passwords and sessions. */
export const SecurityLogPage = () => <AuditLog category="security" label="Security" />;
/** What the owner did with applications, keys, models and aliases. */
export const ChangesLogPage = () => <AuditLog category="changes" label="Changes" withTarget />;
/** The connections of the PC, and pausing it. */
export const PcLogPage = () => <AuditLog category="pc" label="PC" />;

const TIME: Column = { name: "Time" };
const EVENT: Column = { name: "Event" };
const TARGET: Column = { name: "About" };
const IP: Column = { name: "IP address" };

function AuditLog({
  category,
  label,
  withTarget = false,
}: {
  category: AuditCategory;
  label: string;
  /** Elsewhere it is always the same: the one admin, or the one PC. */
  withTarget?: boolean;
}) {
  const log = useAuditLog(category);
  const apps = useApps();
  const names = appNames(apps.data);
  const [open, setOpen] = useState<AuditEntry>();

  return (
    <>
      <PagedLog
        label={label}
        columns={withTarget ? [TIME, EVENT, TARGET, IP] : [TIME, EVENT, IP]}
        query={log}
        emptyText="Nothing has happened yet."
      >
        {(entry) => (
          <LogRow
            key={entry.id}
            at={entry.at}
            onOpen={() => {
              setOpen(entry);
            }}
          >
            <TableCell
              className={`min-w-36 font-medium ${isFailure(entry.action) ? "text-destructive" : ""}`}
            >
              {actionLabel(entry.action)}
            </TableCell>
            {withTarget ? (
              <TableCell className="min-w-28 wrap-anywhere">
                {auditTarget(entry, names) ?? NONE}
              </TableCell>
            ) : null}
            <TableCell className="whitespace-nowrap">{entry.ip ?? NONE}</TableCell>
          </LogRow>
        )}
      </PagedLog>
      {open === undefined ? null : (
        <DetailsDialog
          title={actionLabel(open.action)}
          at={open.at}
          facts={[
            ...(withTarget ? [["About", auditTarget(open, names) ?? NONE] as const] : []),
            ["IP address", open.ip ?? NONE],
            ...auditFacts(open, names),
          ]}
          onClose={() => {
            setOpen(undefined);
          }}
        />
      )}
    </>
  );
}
