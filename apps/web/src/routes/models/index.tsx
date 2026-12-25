import { useState } from "react";
import { EmptyState, ErrorMessage, LoadFailed, Loading } from "@/components/status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useModelOps } from "@/hooks/use-model-ops";
import { useAliases, useModels } from "@/hooks/use-serving";
import { errorMessage } from "@/lib/api";
import { openOpOf } from "@/lib/model-ops";
import type { Alias, Model } from "@/lib/serving-api";
import { Activity } from "./activity";
import { Aliases } from "./aliases";
import { DownloadDialog } from "./download-dialog";
import { ModelRow } from "./model-row";
import { RemovedModels } from "./removed-models";

export function ModelsPage() {
  const models = useModels();
  const aliases = useAliases();
  const ops = useModelOps();
  const [downloading, setDownloading] = useState(false);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">Models</h1>
          <p className="text-sm text-muted-foreground">
            The models on your PC. Only exposed ones can be used through the API.
          </p>
        </div>
        <Button
          disabled={models.data?.online !== true}
          onClick={() => {
            setDownloading(true);
          }}
        >
          Download model
        </Button>
      </div>

      {models.isError || aliases.isError ? (
        <LoadFailed
          message={errorMessage(models.error ?? aliases.error)}
          onRetry={() => {
            void models.refetch();
            void aliases.refetch();
          }}
        />
      ) : models.isPending || aliases.isPending ? (
        <Loading />
      ) : (
        <ModelLists
          online={models.data.online}
          items={models.data.items}
          aliases={aliases.data}
          ops={ops}
        />
      )}
      {downloading ? (
        <DownloadDialog
          onClose={() => {
            setDownloading(false);
          }}
        />
      ) : null}
    </div>
  );
}

function ModelLists({
  online,
  items,
  aliases,
  ops,
}: {
  online: boolean;
  items: readonly Model[];
  /** The switches need them too: switching a model off must be able to warn. */
  aliases: readonly Alias[];
  ops: ReturnType<typeof useModelOps>;
}) {
  const recent = ops.data ?? [];
  const installed = items.filter((m) => m.installed);
  return (
    <div className="flex flex-col gap-10">
      <section aria-label="On your PC" className="flex flex-col gap-4">
        {online ? null : (
          <Alert role="status">
            <AlertDescription>
              Your PC is offline. This is the last known list, and requests fail until it is back.
            </AlertDescription>
          </Alert>
        )}
        {installed.length === 0 ? (
          <EmptyState>
            {online
              ? "No models on your PC. Download one to start."
              : "No models yet. They appear here once your PC is connected and has one installed."}
          </EmptyState>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Model</TableHead>
                <TableHead className="text-right">Exposed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {installed.map((model) => (
                <ModelRow
                  key={model.name}
                  model={model}
                  online={online}
                  op={openOpOf(recent, model.name)}
                  aliases={aliases.filter((a) => a.modelName === model.name).map((a) => a.alias)}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </section>
      {ops.isError ? (
        <ErrorMessage>{`The activity could not be loaded. ${errorMessage(ops.error)}`}</ErrorMessage>
      ) : null}
      <Activity ops={recent} />
      <RemovedModels models={items.filter((m) => !m.installed)} online={online} ops={recent} />
      <Aliases aliases={aliases} models={items} />
    </div>
  );
}
