export const AUTOMATION_COPILOT_HOME: 'CCE_AUTOMATION_COPILOT_HOME';
export const DEFAULT_AUTOMATION_HOME_ROOT: string;
export const STALE_HOME_MS: number;

export function activeCopilotHome(env?: NodeJS.ProcessEnv): string;
export function unsafeOverrideReason(configured: string, allowedRoots?: readonly string[]): string;
export function sweepStaleHomes(root: string, now?: number, maxAgeMs?: number): string[];

export interface CopilotAutomationHomeOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly keepSessions?: boolean;
  readonly root?: string;
  readonly authHome?: string;
  readonly copyAuthentication?: boolean;
  readonly allowedOverrideRoots?: readonly string[];
  readonly now?: () => number;
}

export interface CopilotAutomationHome {
  readonly home: string;
  readonly ownsHome: boolean;
  readonly swept: string[];
  readonly env: NodeJS.ProcessEnv;
  cleanup(): void;
}

export function createCopilotAutomationHome(options?: CopilotAutomationHomeOptions): CopilotAutomationHome;
