import { Action, ActionPanel, Detail, getPreferenceValues } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useRef } from "react";
import { spendToday } from "./report";

export default function Spend() {
  const abortable = useRef<AbortController | null>(null);
  const { apiKey } = getPreferenceValues<Preferences>();
  const { data, error, isLoading } = usePromise(
    () => spendToday(apiKey, abortable.current?.signal),
    [],
    { abortable, failureToastOptions: { title: "Could not load ad spend" } },
  );
  return (
    <Detail
      isLoading={isLoading}
      markdown={error ? "Could not load spend. " + error.message : data}
      actions={
        <ActionPanel>
          <Action.OpenInBrowser
            title="Review Changes"
            url="https://app.adport.dev/dashboard/approvals"
          />
        </ActionPanel>
      }
    />
  );
}
