import { useId, useState } from "react";
import { useSearchParams } from "react-router";
import { CopyButton } from "@/components/copy-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { TableCell } from "@/components/ui/table";
import { useUsageBy } from "@/hooks/use-dashboard";
import { useRequestLog } from "@/hooks/use-logs";
import { useApps } from "@/hooks/use-serving";
import { formatSeconds, NONE } from "@/lib/dashboard";
import { formatCount } from "@/lib/format";
import {
  appLabel,
  appNames,
  failureReason,
  LOG_PERIODS,
  readFilters,
  SOURCE_LABELS,
  STATUS_LABELS,
  writeFilters,
  type AppNames,
  type LogFilters,
} from "@/lib/logs";
import { SOURCE_FILTERS, STATUSES, type RequestEntry } from "@/lib/logs-api";
import { DetailsDialog } from "./details-dialog";
import { LogRow, PagedLog, type Column } from "./paged-log";

const COLUMNS: readonly Column[] = [
  { name: "Time" },
  { name: "From" },
  { name: "Model" },
  { name: "Status" },
  { name: "Tokens", align: "right" },
  { name: "Total time", align: "right" },
];

/** Every request with a valid body, filtered by the page's address. */
export function RequestLogPage() {
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const log = useRequestLog(filters);
  const apps = useApps();
  const names = appNames(apps.data);
  const [open, setOpen] = useState<RequestEntry>();
  const filtered = [filters.app, filters.model, filters.status, filters.source].some(
    (value) => value !== undefined,
  );

  return (
    <div className="flex flex-col gap-6">
      <Filters
        filters={filters}
        names={names}
        onChange={(next) => {
          setParams(writeFilters(next));
        }}
      />
      <PagedLog
        label="Requests"
        columns={COLUMNS}
        query={log}
        emptyText={filtered ? "No requests match these filters." : "No requests in this period."}
      >
        {(entry) => (
          <RequestRow
            key={entry.id}
            entry={entry}
            names={names}
            onOpen={() => {
              setOpen(entry);
            }}
          />
        )}
      </PagedLog>
      {open === undefined ? null : (
        <RequestDialog
          entry={open}
          names={names}
          onClose={() => {
            setOpen(undefined);
          }}
        />
      )}
    </div>
  );
}

function RequestRow({
  entry,
  names,
  onOpen,
}: {
  entry: RequestEntry;
  names: AppNames;
  onOpen: () => void;
}) {
  const { requestedModel, model, status, promptTokens, completionTokens } = entry;
  const known = promptTokens !== null || completionTokens !== null;
  return (
    <LogRow at={entry.at} onOpen={onOpen}>
      <TableCell className="min-w-28 break-words">{requestFrom(entry, names)}</TableCell>
      <TableCell className="min-w-36 wrap-anywhere">
        {model ?? requestedModel}
        {model === requestedModel ? null : (
          <p className="text-xs text-muted-foreground">
            {model === null ? "not found" : `asked for ${requestedModel}`}
          </p>
        )}
      </TableCell>
      <TableCell className="min-w-44">
        <Badge variant={status === "error" ? "destructive" : "secondary"}>
          {STATUS_LABELS[status]}
        </Badge>
        {status === "error" ? <Failure code={entry.errorCode} /> : null}
      </TableCell>
      <NumberCell>
        {known ? formatCount((promptTokens ?? 0) + (completionTokens ?? 0)) : NONE}
      </NumberCell>
      <NumberCell>{formatSeconds(entry.totalMs)}</NumberCell>
    </LogRow>
  );
}

/** Why it failed, in words and as the code that the client got. */
function Failure({ code }: { code: string | null }) {
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      {failureReason(code)} {code === null ? null : <code className="font-mono">{code}</code>}
    </p>
  );
}

function RequestDialog({
  entry,
  names,
  onClose,
}: {
  entry: RequestEntry;
  names: AppNames;
  onClose: () => void;
}) {
  const { tokensPerSec } = entry;
  return (
    <DetailsDialog
      title="Request"
      at={entry.at}
      facts={[
        ["From", requestFrom(entry, names)],
        ["Model asked for", entry.requestedModel],
        ["Model used", entry.model ?? "Not found"],
        [
          "Result",
          <>
            {STATUS_LABELS[entry.status]} (HTTP {entry.httpStatus})
            {entry.status === "error" ? <Failure code={entry.errorCode} /> : null}
          </>,
        ],
        ["Tokens in", count(entry.promptTokens)],
        ["Tokens out", count(entry.completionTokens)],
        [
          "Speed",
          tokensPerSec === null ? NONE : `${formatCount(Math.round(tokensPerSec))} tokens/s`,
        ],
        ["Waited", formatSeconds(entry.queueMs)],
        ["Model loading", formatSeconds(entry.loadMs)],
        ["First token after", formatSeconds(entry.ttftMs)],
        ["Total time", formatSeconds(entry.totalMs)],
        ["Streamed", entry.stream ? "Yes" : "No"],
        [
          "Request ID",
          <span className="flex flex-wrap items-center gap-2">
            <code className="font-mono text-xs">{entry.id}</code>
            <CopyButton text={entry.id} />
          </span>,
        ],
      ]}
      onClose={onClose}
    />
  );
}

/** The application, or the part of llm-hub that asked. */
const requestFrom = ({ appId, source }: RequestEntry, names: AppNames): string =>
  appId === null ? SOURCE_LABELS[source] : appLabel(names, appId);

const count = (n: number | null): string => (n === null ? NONE : formatCount(n));

function NumberCell({ children }: { children: string }) {
  return <TableCell className="text-right whitespace-nowrap tabular-nums">{children}</TableCell>;
}

function Filters({
  filters,
  names,
  onChange,
}: {
  filters: LogFilters;
  names: AppNames;
  onChange: (filters: LogFilters) => void;
}) {
  // The models that were used in the period, also those that are not installed any more.
  const usage = useUsageBy("model", filters.days);
  const failedOnly = filters.status === "error";
  const models = (usage.data?.buckets ?? []).flatMap(({ key }) => (key === null ? [] : [key]));

  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      <Filter
        label="Period"
        value={String(filters.days)}
        options={LOG_PERIODS.map((p) => [String(p.days), p.label])}
        onChange={(days) => {
          onChange({ ...filters, days: Number(days) });
        }}
      />
      <Filter
        label="Application"
        all="All"
        value={filters.app}
        options={[
          ...(names ?? []),
          // A deleted one can still be in the address.
          ...(filters.app === undefined || names?.has(filters.app)
            ? []
            : [[filters.app, appLabel(names, filters.app)] as const]),
        ]}
        onChange={(app) => {
          onChange({ ...filters, app });
        }}
      />
      <Filter
        label="Model"
        all="All"
        value={filters.model}
        options={models.map((name) => [name, name])}
        onChange={(model) => {
          onChange({ ...filters, model });
        }}
      />
      <Filter
        label="Status"
        all="All"
        value={filters.status}
        options={STATUSES.map((status) => [status, STATUS_LABELS[status]])}
        onChange={(status) => {
          onChange({ ...filters, status });
        }}
      />
      <Filter
        label="Source"
        all="All"
        value={filters.source}
        options={SOURCE_FILTERS.map((source) => [source, SOURCE_LABELS[source]])}
        onChange={(source) => {
          onChange({ ...filters, source });
        }}
      />
      <Button
        variant={failedOnly ? "default" : "outline"}
        size="sm"
        className="self-end justify-self-start"
        aria-pressed={failedOnly}
        onClick={() => {
          onChange({ ...filters, status: failedOnly ? undefined : "error" });
        }}
      >
        Failed only
      </Button>
      {writeFilters(filters).size === 0 ? null : (
        <Button
          variant="outline"
          size="sm"
          className="self-end justify-self-start"
          onClick={() => {
            onChange(readFilters(new URLSearchParams()));
          }}
        >
          Clear filters
        </Button>
      )}
    </div>
  );
}

function Filter({
  label,
  all,
  value = "",
  options,
  onChange,
}: {
  label: string;
  /** The text of the choice that does not filter. */
  all?: string;
  value?: string | undefined;
  options: readonly (readonly [value: string, label: string])[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  // A value from the address that is not in the list (yet) must show, because it does filter.
  const known = value === "" || options.some(([option]) => option === value);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect
        id={id}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {all === undefined ? null : <option value="">{all}</option>}
        {known ? null : <option value={value}>{value}</option>}
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
