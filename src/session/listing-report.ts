import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function errorCode (error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

function twoDigits (value: number): string {
  return String(value).padStart(2, '0');
}

export function defaultListingHtmlPath (directory: string, generatedAt = new Date(), detailed = false): string {
  if (!Number.isFinite(generatedAt.getTime()))
    throw new Error('Listing report generatedAt must be a valid timestamp.');
  const stamp = `${twoDigits(generatedAt.getFullYear() % 100)}${twoDigits(generatedAt.getMonth() + 1)}${twoDigits(generatedAt.getDate())}_${twoDigits(generatedAt.getHours())}${twoDigits(generatedAt.getMinutes())}${twoDigits(generatedAt.getSeconds())}`;
  return path.resolve(directory, `copilot-chat-sessions-${detailed ? 'detailed-' : ''}listing-${stamp}.html`);
}

async function saveNewFile (filePath: string, content: string): Promise<void> {
  const handle = await fs.open(filePath, 'wx', 0o600);
  const errors: unknown[] = [];
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } catch (error) {
    errors.push(error);
  }
  try {
    await handle.close();
  } catch (error) {
    errors.push(error);
  }
  if (errors.length) {
    try {
      await fs.unlink(filePath);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT')
        errors.push(error);
    }
    if (errors.length > 1)
      throw new AggregateError(errors, 'Listing HTML could not be written and cleanup was incomplete.');
    throw errors[0];
  }
}

/** Publishes a private local report without replacing existing content unless requested. */
export async function writeListingHtml (
  outputPath: string,
  content: string,
  overwrite = false,
): Promise<string> {
  const destination = path.resolve(outputPath);
  const directory = path.dirname(destination);
  await fs.mkdir(directory, { recursive: true });

  if (!overwrite) {
    try {
      await saveNewFile(destination, content);
      return destination;
    } catch (error) {
      if (errorCode(error) === 'EEXIST')
        throw new Error(`Listing HTML already exists: ${destination}. Choose another --html-output path or pass --overwrite.`);
      throw error;
    }
  }

  const stage = path.join(directory, `.copilot-listing-${randomUUID()}.tmp`);
  let staged = false;
  try {
    await saveNewFile(stage, content);
    staged = true;
    await fs.rename(stage, destination);
    staged = false;
    return destination;
  } catch (error) {
    if (staged) {
      try {
        await fs.unlink(stage);
      } catch (cleanupError) {
        if (errorCode(cleanupError) !== 'ENOENT')
          throw new AggregateError([error, cleanupError], 'Listing HTML publication failed and its staging file could not be removed.');
      }
    }
    throw error;
  }
}


export interface ListingReportBundle {
  terminal: string;
  regularHtml: string;
  detailedHtml: string;
  manifest: string;
  conversationsJson: string;
  conversationsCsv: string;
  groupsJson?: string;
  groupsCsv?: string;
}

function insideOrEqual (root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function rejectReportLinks (directory: string): Promise<void> {
  let current = path.resolve(directory);
  for (;;) {
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink())
        throw new Error('Listing report directories refuse symbolic links and junctions.');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        throw error;
    }
    const parent = path.dirname(current);
    if (parent === current)
      return;
    current = parent;
  }
}

export async function assertSafeListingReportDirectory (
  directory: string,
  nativeRoots: readonly string[] = [],
): Promise<string> {
  const destination = path.resolve(directory);
  const roots = [...nativeRoots, process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot')];
  if (/(?:^|[\\/])(?:workspaceStorage|globalStorage|agentSessionData|session-state|\.copilot)(?:[\\/]|$)/iu.test(destination)
    || roots.some((root) => insideOrEqual(root, destination)))
    throw new Error('Listing report destinations must be outside native session stores.');
  await rejectReportLinks(destination);
  return destination;
}

export async function writeListingReportDirectory (
  directory: string,
  bundle: ListingReportBundle,
  overwrite = false,
  nativeRoots: readonly string[] = [],
): Promise<{ directory: string; files: string[] }> {
  const destination = await assertSafeListingReportDirectory(directory, nativeRoots);
  await fs.mkdir(destination, { recursive: true });
  await rejectReportLinks(destination);
  const files: [string, string][] = [
    ['terminal.txt', bundle.terminal],
    ['regular.html', bundle.regularHtml],
    ['detailed.html', bundle.detailedHtml],
    ['manifest.json', bundle.manifest],
    ['conversations.json', bundle.conversationsJson],
    ['conversations.csv', bundle.conversationsCsv],
  ];
  if (bundle.groupsJson !== undefined && bundle.groupsCsv !== undefined)
    files.push(['groups.json', bundle.groupsJson], ['groups.csv', bundle.groupsCsv]);
  if (!overwrite) {
    for (const [name] of files) {
      try {
        await fs.access(path.join(destination, name));
        throw new Error(`Listing report file already exists: ${path.join(destination, name)}. Choose another --report-dir path or pass --overwrite.`);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
          throw error;
      }
    }
  }
  for (const [name, content] of files)
    await writeListingHtml(path.join(destination, name), content, overwrite);
  return { directory: destination, files: files.map(([name]) => path.join(destination, name)) };
}
