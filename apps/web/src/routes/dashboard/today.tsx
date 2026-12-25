import { ErrorMessage, LoadFailed, Loading } from "@/components/status";
import { useToday } from "@/hooks/use-dashboard";
import { errorMessage } from "@/lib/api";
import { todayTiles } from "@/lib/dashboard";
import { formatTime } from "@/lib/format";

/** Today's numbers, from midnight in the owner's time zone. */
export function Today() {
  const today = useToday();
  return (
    <section className="flex flex-col gap-4" aria-labelledby="today">
      <h2 id="today" className="text-lg font-semibold">
        Today
      </h2>
      {today.data !== undefined ? (
        <>
          {today.isError ? (
            <ErrorMessage>
              {`Not updated since ${formatTime(today.dataUpdatedAt)}. ${errorMessage(today.error)}`}
            </ErrorMessage>
          ) : null}
          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {todayTiles(today.data.totals).map(({ label, value, hint }) => (
              <div key={label} className="rounded-xl border bg-card p-4 shadow-sm">
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="mt-1 text-2xl font-semibold">{value}</dd>
                <dd className="mt-1 text-xs text-muted-foreground">{hint}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : today.isError ? (
        <LoadFailed message={errorMessage(today.error)} onRetry={() => void today.refetch()} />
      ) : (
        <Loading />
      )}
    </section>
  );
}
