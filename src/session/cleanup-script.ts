import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CleanupCategory, CleanupReview } from './cleanup-review.ts';

export interface CleanupScriptAction {
  id: string;
  category: CleanupCategory;
  title: string;
  selector: string;
  sourcePath: string;
  storeRoot: string;
  relativePath: string;
  expectedBytes: number;
  expectedFiles: number;
  expectedMtimeMs: number;
  reviewBytes: number | null;
  prompts: number | null;
  exportKind: 'sdk-events' | 'direct-file';
  exportSource: string;
  evidence: string[];
  producer: string;
  producerConfidence: 'recorded' | 'inferred' | 'unknown';
  recordedCwd: string | null;
  firstPromptPrefix: string | null;
}

const INDEX_ONLY_CATEGORIES = new Set<CleanupCategory>([
  'fix-title', 'new-chat-unknown',
]);

export function assertCleanupPathInsideRoot (target: string, root: string): string {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw new Error(`Refusing cleanup target outside its expected store root: ${target}`);
  return relative;
}
function pathIsInsideRoot (target: string, root: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function safeLstat (target: string) {
  const stat = await fs.lstat(target);
  if (stat.isSymbolicLink())
    throw new Error(`Refusing symbolic link or junction target: ${target}`);
  return stat;
}

async function assertNoReparsePrefix (target: string, root: string): Promise<void> {
  await safeLstat(root);
  const relative = assertCleanupPathInsideRoot(target, root);
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    await safeLstat(current);
  }
}

interface SafeMeasurement {
  bytes: number;
  files: number;
  mtimeMs: number;
}

async function measureSafeTarget (target: string, root: string): Promise<SafeMeasurement> {
  await assertNoReparsePrefix(target, root);
  const walk = async (current: string): Promise<SafeMeasurement> => {
    const stat = await safeLstat(current);
    if (!stat.isDirectory())
      return { bytes: stat.size, files: 1, mtimeMs: Math.round(stat.mtimeMs) };
    let bytes = 0;
    let files = 0;
    let mtimeMs = Math.round(stat.mtimeMs);
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const child = path.join(current, entry.name);
      if (entry.isSymbolicLink())
        throw new Error(`Refusing cleanup target that contains a symbolic link or junction: ${child}`);
      const measured = await walk(child);
      bytes += measured.bytes;
      files += measured.files;
      mtimeMs = Math.max(mtimeMs, measured.mtimeMs);
    }
    return { bytes, files, mtimeMs };
  };
  return walk(target);
}

export async function buildCleanupScriptActions (
  review: CleanupReview,
  category: CleanupCategory,
  selection: { only?: readonly string[]; exclude?: readonly string[] } = {},
): Promise<CleanupScriptAction[]> {
  if (category === 'large-review-only')
    throw new Error('Large chats are review-only in this version. --write-cleanup-script refuses large-review-only.');
  if (INDEX_ONLY_CATEGORIES.has(category) || review.categoryStorageGroups.get(category) === 'index-only')
    throw new Error(`Cleanup category '${category}' has no file-backed targets. Script generation is refused.`);
  const categoryCandidates = review.candidates.filter((candidate) => candidate.categories.includes(category));
  if (!categoryCandidates.length)
    throw new Error(`Cleanup category '${category}' has no candidates. No script was written.`);
  const resolve = (value: string): CleanupReview['candidates'][number] => {
    if (/^[1-9]\d*$/u.test(value)) {
      const candidate = categoryCandidates[Number(value) - 1];
      if (candidate)
        return candidate;
    } else {
      const needle = value.toLowerCase();
      const candidate = categoryCandidates.find((item) => item.selector.toLowerCase() === needle);
      if (candidate)
        return candidate;
    }
    throw new Error(`Selector '${value}' is not in cleanup category '${category}'. Copy a selector or row number from that category list.`);
  };
  const only = new Set((selection.only ?? []).map((value) => resolve(value).candidateId));
  const excluded = new Set((selection.exclude ?? []).map((value) => resolve(value).candidateId));
  const candidates = categoryCandidates.filter((candidate) =>
    (!selection.only?.length || only.has(candidate.candidateId)) && !excluded.has(candidate.candidateId));
  if (!candidates.length)
    throw new Error(`Cleanup category '${category}' has no candidates after --only and --exclude. No script was written.`);
  if (candidates.some((candidate) => candidate.categories.includes('large-review-only')))
    throw new Error(`Cleanup category '${category}' includes a chat at least 20 MiB. Large chats can't be scripted in this version.`);
  if (candidates.some((candidate) => candidate.changedDuringReview || candidate.scriptSources.length === 0
    || candidate.bytes.complete !== true))
    throw new Error(`Cleanup category '${category}' isn't fully file-backed. Review its changed or unknown rows, then try again.`);
  const actions: CleanupScriptAction[] = [];
  for (const candidate of candidates) {
    const evidence = candidate.evidence.filter((item) => item.code === category || category === 'uncatalogued-sdk-folder')
      .map((item) => `${item.text} [${item.source}]`);
    for (const [sourceIndex, source] of candidate.scriptSources.entries()) {
      if (source.kind === 'sdk-folder'
        && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(path.basename(source.path)))
        throw new Error(`Refusing SDK cleanup target without a UUID folder name: ${source.path}`);
      const relativePath = assertCleanupPathInsideRoot(source.path, source.root);
      const measured = await measureSafeTarget(source.path, source.root);
      actions.push({
        id: `${candidate.candidateId}:${actions.length + 1}`,
        category,
        title: candidate.title,
        selector: candidate.selector,
        sourcePath: path.resolve(source.path),
        storeRoot: path.resolve(source.root),
        relativePath,
        expectedBytes: measured.bytes,
        expectedFiles: measured.files,
        expectedMtimeMs: measured.mtimeMs,
        reviewBytes: sourceIndex === 0 ? candidate.bytes.value : 0,
        prompts: candidate.prompts,
        exportKind: source.kind === 'sdk-folder' ? 'sdk-events' : 'direct-file',
        exportSource: source.kind === 'sdk-folder' ? path.join(source.path, 'events.jsonl') : source.path,
        evidence,
        producer: candidate.producer.label,
        producerConfidence: candidate.producer.confidence,
        recordedCwd: candidate.oneShotSource.cwd,
        firstPromptPrefix: candidate.oneShotSource.firstPromptPrefix,
      });
    }
  }
  return actions;
}

const RESTORE_SCRIPT = `param([switch]$Apply, [switch]$WhatIf)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ManifestPath = Join-Path $PSScriptRoot 'manifest.json'
if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) { throw 'manifest.json is missing.' }
$Manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
function Confirm-Inside([string]$Path, [string]$Root) {
  $full = [IO.Path]::GetFullPath($Path)
  $base = [IO.Path]::GetFullPath($Root).TrimEnd('\\')
  $prefix = $base + [IO.Path]::DirectorySeparatorChar
  if ($full -ne $base -and -not $full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw "SAFETY: path is outside its expected root: $full"
  }
  return $full
}
function Confirm-NoReparse([string]$Path, [string]$Root) {
  Confirm-Inside $Path $Root | Out-Null
  $full = [IO.Path]::GetFullPath($Path)
  $base = [IO.Path]::GetFullPath($Root).TrimEnd('\\')
  $relative = $full.Substring($base.Length).TrimStart('\\', '/')
  if ($relative.StartsWith('..') -or [IO.Path]::IsPathRooted($relative)) { throw "SAFETY: unsafe relative path $relative" }
  $rootItem = Get-Item -LiteralPath $Root -Force
  if (($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "SAFETY: root is a link: $Root" }
  $cursor = $Root
  foreach ($part in ($relative -split '[\\\\/]')) {
    if (-not $part) { continue }
    $cursor = Join-Path $cursor $part
    if (-not (Test-Path -LiteralPath $cursor)) { continue }
    $item = Get-Item -LiteralPath $cursor -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "SAFETY: path contains a link: $cursor" }
  }
}
$moved = 0
$skipped = 0
foreach ($entry in $Manifest.entries) {
  $source = Confirm-Inside $entry.quarantinePath $PSScriptRoot
  $original = Confirm-Inside $entry.originalPath $entry.storeRoot
  try {
    Confirm-NoReparse $source $PSScriptRoot
    if (-not (Test-Path -LiteralPath $source)) { Write-Host "SKIP missing quarantine item: $($entry.originalPath)"; $skipped++; continue }
    if (Test-Path -LiteralPath $original) { Write-Host "SKIP original path is occupied: $original"; $skipped++; continue }
    Write-Host "RESTORE: $source -> $original"
    if (-not $Apply -or $WhatIf) { continue }
    Confirm-NoReparse (Split-Path -Parent $original) $entry.storeRoot
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $original) | Out-Null
    Move-Item -LiteralPath $source -Destination $original
    $moved++
  } catch {
    if ($_.Exception.Message.StartsWith('SAFETY:')) {
      Write-Warning "SKIP $($entry.originalPath): $($_.Exception.Message)"
      $skipped++
      continue
    }
    throw
  }
}
if (-not $Apply -or $WhatIf) {
  Write-Host "Dry run only. $skipped skipped. Re-run this script with -Apply to restore."
} else {
  Write-Host "Restore summary: $moved moved, $skipped skipped."
}
`;

function restoreBase64 (): string {
  return Buffer.from(RESTORE_SCRIPT, 'utf8').toString('base64');
}

async function assertWritableParent (filePath: string): Promise<void> {
  let current = path.dirname(path.resolve(filePath));
  const missing: string[] = [];
  while (true) {
    try {
      const stat = await safeLstat(current);
      if (!stat.isDirectory())
        throw new Error(`Script parent isn't a folder: ${current}`);
      break;
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT')
        throw error;
      missing.push(current);
      const parent = path.dirname(current);
      if (parent === current)
        throw error;
      current = parent;
    }
  }
  for (const folder of missing.reverse())
    await fs.mkdir(folder);
}

export function formatCleanupPowerShellScript (
  actions: readonly CleanupScriptAction[],
  toolEntry: string,
  options: { quarantineBase?: string } = {},
): string {
  if (!actions.length)
    throw new Error('Cannot write a cleanup script with no actions.');
  const payload = Buffer.from(JSON.stringify(actions), 'utf8').toString('base64');
  const entry = path.resolve(toolEntry);
  const quarantineBase = options.quarantineBase === undefined
    ? null
    : path.resolve(options.quarantineBase);
  const commentLine = (value: string) => value.replace(/[\r\n]+/gu, ' ');
  const formatBytes = (bytes: number) => `${bytes.toLocaleString('en-US')} bytes`;
  const grouped = new Map<string, { count: number; bytes: number }>();
  for (const action of actions) {
    const key = `${action.recordedCwd ?? '<no recorded cwd>'}\u0000${action.firstPromptPrefix ?? '<no recorded prompt>'}`;
    const value = grouped.get(key) ?? { count: 0, bytes: 0 };
    value.count += 1;
    value.bytes += action.reviewBytes ?? 0;
    grouped.set(key, value);
  }
  const allGroups = [...grouped].sort((left, right) =>
    right[1].count - left[1].count || right[1].bytes - left[1].bytes || left[0].localeCompare(right[0]));
  const grouping = allGroups.slice(0, 8).map(([key, value]) => {
    const [cwd, prompt] = key.split('\u0000');
    return `#   ${commentLine(cwd!)} | "${commentLine(prompt!)}": ${value.count}, ${formatBytes(value.bytes)}`;
  }).join('\n');
  const omitted = allGroups.length > 8
    ? `\n#   ... ${allGroups.length - 8} smaller source group${allGroups.length - 8 === 1 ? '' : 's'} omitted`
    : '';
  const comment = (value: string) => commentLine(value).replaceAll("'", "''");
  const actionComments = actions.map((action, index) => [
    `# Action ${index + 1}`,
    `# title: ${comment(action.title)}`,
    `# selector: ${comment(action.selector)}`,
    `# size: ${action.expectedBytes} bytes in ${action.expectedFiles} files`,
    `# category: ${action.category}`,
    `# evidence: ${comment(action.evidence.join(' | '))}`,
    ...(action.category === 'one-shot-run' ? [
      action.recordedCwd === null
        ? '# cwd: <not recorded>'
        : `# cwd: ${comment(action.recordedCwd)} (recorded)`,
      action.firstPromptPrefix === null
        ? '# first prompt prefix: <not recorded>'
        : `# first prompt prefix: ${comment(action.firstPromptPrefix)} (recorded)`,
    ] : []),
    `# producer/client: ${comment(action.producer)} (${action.producerConfidence})`,
    `# path: ${comment(action.sourcePath)}`,
  ].join('\n')).join('\n#\n');
  const groupingHeader = actions[0]!.category === 'one-shot-run'
    ? `# Top recorded source groups (cwd + first-prompt prefix):\n${grouping}${omitted}`
    : `# Actions: ${actions.length}`;
  return `# Generated by copilot-chat-exporter.
# This script is a dry run unless -Apply is supplied.
${groupingHeader}
#
${actionComments}
#
param([switch]$Apply, [switch]$WhatIf)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ToolEntry = '${entry.replaceAll("'", "''")}'
if (-not (Test-Path -LiteralPath $ToolEntry -PathType Leaf)) {
  throw "Cleanup script tool entry is missing: '$ToolEntry'. Recreate this script from the current checkout."
}
$Payload = '${payload}'
$Actions = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
${quarantineBase === null
    ? "$QuarantineBase = Join-Path $env:USERPROFILE '.copilot\\cce-quarantine'"
    : `$QuarantineBase = '${quarantineBase.replaceAll("'", "''")}'`}
$Stamp = Get-Date -Format 'yyMMdd-HHmm'
$QuarantineRoot = Join-Path $QuarantineBase $Stamp
$RestoreBase64 = '${restoreBase64()}'
$UnixEpoch = [DateTime]::SpecifyKind([DateTime]'1970-01-01T00:00:00', [DateTimeKind]::Utc)
function Confirm-Inside([string]$Path, [string]$Root) {
  $full = [IO.Path]::GetFullPath($Path)
  $base = [IO.Path]::GetFullPath($Root).TrimEnd('\\')
  $prefix = $base + [IO.Path]::DirectorySeparatorChar
  if ($full -eq $base -or -not $full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw "SAFETY: path is outside its expected store root: $full"
  }
  return $full
}
function Confirm-NoReparseExistingAncestors([string]$Path) {
  $cursor = [IO.Path]::GetFullPath($Path)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      $item = Get-Item -LiteralPath $cursor -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "SAFETY: path contains a link: $cursor" }
    }
    $parent = Split-Path -Parent $cursor
    if (-not $parent -or $parent -eq $cursor) { break }
    $cursor = $parent
  }
}
function Confirm-NoReparseAncestors([string]$Path, [string]$Root) {
  Confirm-Inside $Path $Root | Out-Null
  $full = [IO.Path]::GetFullPath($Path)
  $base = [IO.Path]::GetFullPath($Root).TrimEnd('\\')
  $relative = $full.Substring($base.Length).TrimStart('\\', '/')
  $cursor = $Root
  $rootItem = Get-Item -LiteralPath $Root -Force
  if (($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "SAFETY: root is a link: $Root" }
  foreach ($part in ($relative -split '[\\\\/]')) {
    if (-not $part) { continue }
    $cursor = Join-Path $cursor $part
    if (-not (Test-Path -LiteralPath $cursor)) { continue }
    $item = Get-Item -LiteralPath $cursor -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "SAFETY: path contains a link: $cursor" }
  }
}
function Measure-SafeTarget([string]$Path, [string]$Root) {
  Confirm-NoReparseAncestors $Path $Root
  function Measure-Item([IO.FileSystemInfo]$Item) {
    if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "SAFETY: path contains a link: $($Item.FullName)" }
    $mtime = [int64][Math]::Round(($Item.LastWriteTimeUtc - $UnixEpoch).TotalMilliseconds)
    if ($Item.PSIsContainer) {
      $bytes = [int64]0
      $files = [int64]0
      $lock = $false
      foreach ($child in Get-ChildItem -LiteralPath $Item.FullName -Force) {
        $part = Measure-Item $child
        $bytes += $part.Bytes
        $files += $part.Files
        $mtime = [Math]::Max($mtime, $part.MtimeMs)
        $lock = $lock -or $part.Lock
      }
      if (@(Get-ChildItem -LiteralPath $Item.FullName -Force -Filter 'inuse.*.lock').Count -gt 0) { $lock = $true }
      return [pscustomobject]@{ Bytes = $bytes; Files = $files; MtimeMs = $mtime; Lock = $lock }
    }
    $lock = $Item.Name -like 'inuse.*.lock'
    return [pscustomobject]@{ Bytes = [int64]$Item.Length; Files = [int64]1; MtimeMs = $mtime; Lock = $lock }
  }
  return Measure-Item (Get-Item -LiteralPath $Path -Force)
}
function Write-Manifest([array]$Entries, [string]$Status) {
  $document = [pscustomobject]@{
    schemaVersion = 1
    generatedAt = (Get-Date).ToUniversalTime().ToString('o')
    status = $Status
    category = $Actions[0].category
    quarantineRoot = $QuarantineRoot
    entries = @($Entries)
  }
  $json = $document | ConvertTo-Json -Depth 8
  [IO.File]::WriteAllText((Join-Path $QuarantineRoot 'manifest.json'), $json, (New-Object Text.UTF8Encoding($false)))
}
$planned = 0
$moved = 0
$skipped = 0
$entries = @()
$doApply = $Apply -and -not $WhatIf
if ($doApply -and (Test-Path -LiteralPath $QuarantineRoot)) {
  throw "Quarantine path already exists: $QuarantineRoot. Wait for a new minute or use a different script run."
}
if ($doApply) { Confirm-NoReparseExistingAncestors $QuarantineBase }
foreach ($action in $Actions) {
  Write-Host "# $($action.title)"
  Write-Host "# selector: $($action.selector)"
  Write-Host "# size: $($action.expectedBytes) bytes in $($action.expectedFiles) files"
  Write-Host "# category: $($action.category)"
  Write-Host "# evidence: $($action.evidence -join ' | ')"
  if ($action.category -eq 'one-shot-run') {
    if ($action.recordedCwd) { Write-Host "# cwd: $($action.recordedCwd) (recorded)" }
    else { Write-Host "# cwd: <not recorded>" }
    if ($action.firstPromptPrefix) { Write-Host "# first prompt prefix: $($action.firstPromptPrefix) (recorded)" }
    else { Write-Host "# first prompt prefix: <not recorded>" }
  }
  Write-Host "# producer/client: $($action.producer) ($($action.producerConfidence))"
  Write-Host "# path: $($action.sourcePath)"
  try {
    $source = Confirm-Inside $action.sourcePath $action.storeRoot
    if (-not (Test-Path -LiteralPath $source)) { Write-Warning "SKIP missing source: $source"; $skipped++; continue }
    $state = Measure-SafeTarget $source $action.storeRoot
    if ($state.Lock) { Write-Warning "SKIP active session lock: $source"; $skipped++; continue }
    if ($state.Bytes -ne [int64]$action.expectedBytes -or $state.Files -ne [int64]$action.expectedFiles -or $state.MtimeMs -ne [int64]$action.expectedMtimeMs) {
      Write-Warning "SKIP source changed since review: $source"
      $skipped++
      continue
    }
    $destination = Join-Path $QuarantineRoot $action.relativePath
    Confirm-Inside $destination $QuarantineRoot | Out-Null
    if (Test-Path -LiteralPath $destination) { Write-Warning "SKIP quarantine destination exists: $destination"; $skipped++; continue }
    Write-Host "MOVE: $source -> $destination"
    $planned++
    if (-not $doApply) { continue }
    if (-not (Test-Path -LiteralPath $QuarantineRoot)) {
      if (Test-Path -LiteralPath $QuarantineRoot) { throw "Quarantine path appeared during the run: $QuarantineRoot" }
      New-Item -ItemType Directory -Force -Path $QuarantineRoot | Out-Null
      Write-Manifest $entries 'running'
      [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($RestoreBase64)) |
        Set-Content -LiteralPath (Join-Path $QuarantineRoot 'restore.ps1') -Encoding utf8
    }
    if ([int]$action.prompts -gt 0) {
      $exportFolder = Join-Path $QuarantineRoot ('exports\\' + $action.id.Replace(':', '-'))
      New-Item -ItemType Directory -Force -Path $exportFolder | Out-Null
      $exportPath = Join-Path $exportFolder 'chat.md'
      if ($action.exportKind -eq 'sdk-events') {
        & node $ToolEntry '--sdk-events' $action.exportSource $exportPath
      } else {
        & node $ToolEntry $action.exportSource $exportPath
      }
      if ($LASTEXITCODE -ne 0) { Write-Warning "SKIP export failed: $($action.selector)"; $skipped++; continue }
      if (-not (Test-Path -LiteralPath $exportPath -PathType Leaf)) {
        Write-Warning "SKIP export produced no Markdown: $($action.selector)"
        $skipped++
        continue
      }
    }
    $state = Measure-SafeTarget $source $action.storeRoot
    if ($state.Lock -or $state.Bytes -ne [int64]$action.expectedBytes -or $state.Files -ne [int64]$action.expectedFiles -or $state.MtimeMs -ne [int64]$action.expectedMtimeMs) {
      Write-Warning "SKIP source changed before move: $source"
      $skipped++
      continue
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
    Move-Item -LiteralPath $source -Destination $destination
    $entries += [pscustomobject]@{
      id = $action.id
      originalPath = $action.sourcePath
      quarantinePath = $destination
      storeRoot = $action.storeRoot
      relativePath = $action.relativePath
      bytes = $state.Bytes
      files = $state.Files
      selector = $action.selector
      category = $action.category
      exportPath = $(if ([int]$action.prompts -gt 0) { $exportPath } else { $null })
      movedAt = (Get-Date).ToUniversalTime().ToString('o')
    }
    $moved++
    Write-Manifest $entries 'running'
  } catch {
    if ($_.Exception.Message.StartsWith('SAFETY:')) {
      Write-Warning "SKIP $($action.sourcePath): $($_.Exception.Message)"
      $skipped++
      continue
    }
    throw
  }
}
if ($doApply) {
  if (Test-Path -LiteralPath $QuarantineRoot) { Write-Manifest $entries 'complete' }
  Write-Host "Cleanup summary: $moved moved, $skipped skipped, $planned planned."
  if (Test-Path -LiteralPath (Join-Path $QuarantineRoot 'restore.ps1')) {
    Write-Host "Restore script: $(Join-Path $QuarantineRoot 'restore.ps1')"
  }
} else {
  Write-Host "Dry run only: $planned planned, $skipped skipped. Re-run this script with -Apply to act."
}
`;
}

export async function writeCleanupPowerShellScript (
  review: CleanupReview,
  category: CleanupCategory,
  filePath: string,
  toolEntry: string,
  selection: { only?: readonly string[]; exclude?: readonly string[] } = {},
): Promise<{ path: string; actions: CleanupScriptAction[] }> {
  const actions = await buildCleanupScriptActions(review, category, selection);
  const output = path.resolve(filePath);
  if (!output.toLowerCase().endsWith('.ps1'))
    throw new Error('--write-cleanup-script requires a .ps1 output path.');
  for (const action of actions)
    if (pathIsInsideRoot(output, action.storeRoot))
      throw new Error(`Refusing to write cleanup script inside a native session store: ${output}`);
  await assertWritableParent(output);
  await fs.writeFile(output, formatCleanupPowerShellScript(actions, toolEntry), { flag: 'wx', encoding: 'utf8' });
  return { path: output, actions };
}

export async function writeCleanupRestoreScript (quarantineFolder: string): Promise<string> {
  const folder = path.resolve(quarantineFolder);
  const stat = await fs.lstat(folder);
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error(`--restore requires a real quarantine folder: ${folder}`);
  const manifestPath = path.join(folder, 'manifest.json');
  const manifestStat = await fs.lstat(manifestPath);
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile())
    throw new Error(`Quarantine manifest is missing or isn't a regular file: ${manifestPath}`);
  const manifest: unknown = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  if (manifest === null || typeof manifest !== 'object' || !Array.isArray((manifest as { entries?: unknown }).entries))
    throw new Error(`Quarantine manifest has an invalid entry list: ${manifestPath}`);
  const output = path.join(folder, 'restore.ps1');
  try {
    const existing = await fs.lstat(output);
    if (existing.isSymbolicLink() || !existing.isFile())
      throw new Error(`Restore output path isn't a regular file: ${output}`);
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT')
      throw error;
  }
  await fs.writeFile(output, RESTORE_SCRIPT, { encoding: 'utf8' });
  return output;
}
