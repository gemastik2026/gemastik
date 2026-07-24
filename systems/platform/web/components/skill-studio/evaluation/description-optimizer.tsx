"use client";

interface DescriptionOptimizerProps {
  result?: {
    iterations: Array<{
      iteration: number;
      description: string;
      trainScore: number;
      testScore: number;
      trainConsistency: number;
      testConsistency: number;
    }>;
    selected?: { description: string; testScore: number };
    originalScore: number;
  };
  onMerge: (description: string) => void;
}

export function DescriptionOptimizer({ result, onMerge }: DescriptionOptimizerProps) {
  if (!result || !result.iterations.length) return null;

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">Optimasi deskripsi trigger</h3>
      <div className="grid grid-cols-2 gap-4">
        <div className="border rounded-lg p-4">
          <p className="text-sm text-muted-foreground">Skor test sebelum</p>
          <p className="text-2xl font-bold">{(result.originalScore * 100).toFixed(0)}%</p>
        </div>
        <div className="border rounded-lg p-4">
          <p className="text-sm text-muted-foreground">Skor test sesudah</p>
          <p className="text-2xl font-bold">
            {result.selected ? (result.selected.testScore * 100).toFixed(0) : "-"}%
          </p>
        </div>
      </div>
      {result.selected && (
        <button
          onClick={() => onMerge(result.selected!.description)}
          className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm"
        >
          Gunakan description ini
        </button>
      )}
    </div>
  );
}
