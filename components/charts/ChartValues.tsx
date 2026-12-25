import { useId, useState, type ReactNode } from "react";
import { LoadingRegion } from "@/components/ui/LoadingRegion";
import { Skeleton } from "@/components/ui/Skeleton";

const toggleClass = "py-2 text-fg-secondary underline underline-offset-4 hover:text-fg";

/** Reserve the toggle's line box too. Otherwise scroll anchoring moves the
 * restored register when the balance history arrives after Back. */
export function ChartPlaceholder({
  height,
  testId,
  label,
}: {
  height: number;
  testId: string;
  /** What a screen reader hears while the chart loads, such as "Loading net worth". */
  label: string;
}) {
  return (
    <LoadingRegion label={label}>
      <Skeleton data-testid={testId} style={{ height }} />
      <div className="invisible text-sm">
        <span className={`inline-block ${toggleClass}`}>Show values</span>
      </div>
    </LoadingRegion>
  );
}

/** Keep the table available to screen readers even when visually collapsed. */
export function ChartValues({ children }: { children: ReactNode }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="min-w-0 text-sm">
      <button
        type="button"
        className={toggleClass}
        aria-expanded={visible}
        aria-controls={id}
        onClick={() => setVisible(!visible)}
      >
        {visible ? "Hide values" : "Show values"}
      </button>
      <div
        id={id}
        className={visible
          ? "max-h-64 overflow-auto text-right tabular-nums [&_table]:w-full [&_td]:p-2 [&_th]:p-2 [&_tr]:border-b [&_tr]:border-border"
          : "sr-only"}
      >
        {children}
      </div>
    </div>
  );
}
