import { CircleAlertIcon } from "lucide-react";

import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** A failed fork summary blocks sends until the user retries it or keeps the full history. */
export function forkCompactionFailedBannerItem(input: {
  readonly message: string | undefined;
  readonly onRetry: () => void;
  readonly onFullHistory: () => void;
}): ComposerBannerStackItem {
  return {
    id: "fork-compaction-failed",
    variant: "error",
    icon: <CircleAlertIcon />,
    title: "This fork's summary failed",
    description: input.message ?? "Retry it, or continue with the full history.",
    actions: (
      <>
        <Button size="xs" variant="ghost" onClick={input.onRetry}>
          Retry
        </Button>
        <Button size="xs" variant="ghost" onClick={input.onFullHistory}>
          Continue with full history
        </Button>
      </>
    ),
  };
}
