import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { EmptyState, LoadFailed, Loading } from "@/components/status";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useApps } from "@/hooks/use-serving";
import { errorMessage } from "@/lib/api";
import { formatLastUsed } from "@/lib/format";
import type { Application } from "@/lib/serving-api";
import { AppDialog } from "./app-dialog";

export function AppsPage() {
  const apps = useApps();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">Applications</h1>
          <p className="text-sm text-muted-foreground">
            Scripts and apps that use your models through the API.
          </p>
        </div>
        <Button
          onClick={() => {
            setCreating(true);
          }}
        >
          New application
        </Button>
      </div>

      {apps.isPending ? (
        <Loading />
      ) : apps.isError ? (
        <LoadFailed message={errorMessage(apps.error)} onRetry={() => void apps.refetch()} />
      ) : (
        <AppList apps={apps.data} />
      )}

      {creating ? (
        <AppDialog
          onSaved={(app) => void navigate(`/apps/${app.id}`)}
          onClose={() => {
            setCreating(false);
          }}
        />
      ) : null}
    </div>
  );
}

function AppList({ apps }: { apps: readonly Application[] }) {
  if (apps.length === 0) {
    return <EmptyState>No applications yet. Create one, then give it an API key.</EmptyState>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Active keys</TableHead>
          <TableHead>Last used</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {apps.map((app) => (
          <TableRow key={app.id}>
            <TableCell>
              <Link
                to={`/apps/${app.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {app.name}
              </Link>
              {app.description === null ? null : (
                <p className="line-clamp-2 max-w-md break-words text-muted-foreground">
                  {app.description}
                </p>
              )}
            </TableCell>
            <TableCell>{app.activeKeyCount}</TableCell>
            <TableCell className="whitespace-nowrap">{formatLastUsed(app.lastUsedAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
