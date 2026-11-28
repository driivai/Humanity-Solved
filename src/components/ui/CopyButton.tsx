"use client";

import { useState } from "react";
import { Button, type ButtonProps } from "./Button";
import { CopyIcon, ConfirmedIcon } from "./icons";
import { toast } from "./Toast";

/** Copies `value` to the clipboard and confirms with a label change + toast. */
export function CopyButton({
  value,
  label = "Copy",
  copiedLabel = "Copied",
  onCopied,
  ...rest
}: { value: string; label?: string; copiedLabel?: string; onCopied?: () => void } & Omit<ButtonProps, "onClick" | "value">) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      {...rest}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          toast("Copied to clipboard", { tone: "success", duration: 2000 });
          onCopied?.();
          setTimeout(() => setCopied(false), 1800);
        } catch {
          toast("Couldn't copy. Select the text and copy it manually.", { tone: "error" });
        }
      }}
    >
      {copied ? <ConfirmedIcon className="h-3.5 w-3.5 text-confirmed" /> : <CopyIcon className="h-3.5 w-3.5" />}
      {copied ? copiedLabel : label}
    </Button>
  );
}
