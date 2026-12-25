import { PositionsTable } from "@/components/accounts/PositionsTable";
import type { PositionSummary } from "@/lib/investments";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";

type InvestmentPositionsSectionProps = {
  isVisible: boolean;
  isLoading: boolean;
  positions: PositionSummary[];
  cashBalanceCents?: number;
  bookId?: string;
};

export function InvestmentPositionsSection({
  isVisible,
  isLoading,
  positions,
  cashBalanceCents,
  bookId,
}: InvestmentPositionsSectionProps) {
  if (!isVisible) {
    return null;
  }

  return (
    <div
      className="px-6 py-4 border-b border-border bg-surface-secondary"
      // Reserve the heading, columns, a holding and the cash/total rows.
      style={isLoading ? { minHeight: "25rem" } : undefined}
      data-testid="investment-positions-section"
    >
      {isLoading && positions.length === 0 ? (
        <LoadingRegion
          label="Loading positions"
          className="bg-surface rounded-lg border border-border shadow-soft px-6 py-8"
          data-testid="investment-positions-loading"
        >
          <Skeleton className="h-5 w-32" />
          <div className="mt-6 space-y-3">
            {[1, 2, 3].map((row) => (
              <Skeleton key={row} className="h-4" />
            ))}
          </div>
        </LoadingRegion>
      ) : (
        <PositionsTable
          positions={positions}
          cashBalanceCents={cashBalanceCents}
          bookId={bookId}
        />
      )}
    </div>
  );
}
