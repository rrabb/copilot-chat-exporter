/** Parse a listing byte threshold. KB, MB and GB use 1024-based units. */
export function parseListingByteSize (value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)(B|KB|MB|GB|KIB|MIB|GIB)?$/iu.exec(value.trim());
  if (!match)
    return null;
  const amount = Number(match[1]);
  const unit = match[2]?.toUpperCase() ?? 'B';
  if (!Number.isFinite(amount) || amount < 0)
    return null;
  if (unit === 'B' && !Number.isSafeInteger(amount))
    return null;
  const factor = unit === 'B' ? 1
    : unit === 'KB' || unit === 'KIB' ? 1024
      : unit === 'MB' || unit === 'MIB' ? 1024 ** 2 : 1024 ** 3;
  const bytes = amount * factor;
  return Number.isSafeInteger(bytes) ? bytes : null;
}


export function formatListingByteSize (bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw new RangeError('Listing byte size must be a nonnegative safe integer.');
  const units = [
    ['GiB', 1024 ** 3], ['MiB', 1024 ** 2], ['KiB', 1024],
  ] as const;
  for (const [unit, factor] of units) {
    if (bytes >= factor)
      return `${(bytes / factor).toFixed(1)} ${unit}`;
  }
  return `${bytes} B`;
}
