import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useRunningAppVersion } from "../../state/desktopUpdate";
import { InlineButton } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function AboutVersionTitle() {
  const gt = useGT();
  const messages = useMessages();
  const version = useRunningAppVersion();
  const [copiedVersion, setCopiedVersion] = useState<string | null>(null);
  const { copyToClipboard, isCopied: hasCopied } = useCopyToClipboard<string>({
    target: {
      target: "version",
      unavailableMessage: msg("Clipboard API is unavailable while copying version."),
      failureMessage: msg("Failed to copy version to the clipboard."),
    },
    onCopy: setCopiedVersion,
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy version`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });

  const isCopied = hasCopied && copiedVersion === version;

  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <span>
        <T>Version</T>
      </span>
      <code className="inline-flex items-center gap-2 text-2xs font-medium">
        <SharedTooltipTrigger
          render={
            <InlineButton
              tone="muted"
              aria-label={isCopied ? gt`Copied` : gt`Copy version ${{ version }}`}
              onClick={() => copyToClipboard(version, version)}
            >
              {version}
            </InlineButton>
          }
          label={isCopied ? gt`Copied` : gt`Copy version`}
        />
      </code>
    </span>
  );
}
