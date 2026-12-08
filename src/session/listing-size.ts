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
