// Each "alternative|" is its own inline-block, so long alternations wrap cleanly.
export function PatternText({ pattern }: { pattern: string }) {
  const parts = pattern.split('|');
  return (
    <span class="pattern">
      {parts.map((p, i) => (
        <span key={i} class="seg">
          {i < parts.length - 1 ? `${p}|` : p}
        </span>
      ))}
    </span>
  );
}
