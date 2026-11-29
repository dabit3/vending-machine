import { MarkdownText } from "@/components/MarkdownText";
import {
  claimInstructionsCopyText,
  resolveClaimInstructions,
} from "@/lib/claim-instructions";

export { claimInstructionsCopyText, resolveClaimInstructions };

export function ClaimInstructions({
  value,
  id,
  className,
}: {
  value: string;
  id?: string;
  className?: string;
}) {
  return (
    <MarkdownText
      id={id}
      value={resolveClaimInstructions(value)}
      className={className}
    />
  );
}
