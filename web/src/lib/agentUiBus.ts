import type {
  BilingualMode,
  IntelItemType,
  RankingPresetId,
  RankingWeights,
  ReaderFontSize,
  ReaderTheme,
} from '../types/paper';

export type FloatingAgentState = 'collapsed' | 'half' | 'expanded';

export interface AgentViewportContext {
  route: string;
  activePaperId?: string | null;
  activePaperTitle?: string | null;
  activeChannel?: 'all' | IntelItemType;
  activeTimeTab?: 'today' | 'trending' | 'month' | 'all';
}

export interface FeedControlPayload {
  itemType?: 'all' | IntelItemType;
  timeTab?: 'today' | 'trending' | 'month' | 'all';
  date?: string;
  tag?: string;
  search?: string;
  unreadOnly?: boolean;
  rankingPreset?: Exclude<RankingPresetId, 'custom'>;
  rankingWeights?: Partial<RankingWeights>;
  translateTitles?: boolean;
  openWeightTuner?: boolean;
  focusTopicId?: string | null;
}

export interface ReaderControlPayload {
  bilingualMode?: BilingualMode;
  fontSize?: ReaderFontSize;
  theme?: ReaderTheme;
  headingId?: string;
}

export type AgentUiCommand =
  | { type: 'feed_control'; payload: FeedControlPayload; label: string; undoPatchId?: string }
  | { type: 'open_paper'; paperId: string; headingId?: string; label: string; undoPatchId?: string }
  | { type: 'reader_control'; payload: ReaderControlPayload; label: string; undoPatchId?: string }
  | { type: 'open_map'; paperId?: string; topic?: string; label: string; undoPatchId?: string }
  | { type: 'navigate'; path: string; label: string; undoPatchId?: string }
  | { type: 'studio_mutation'; label: string; undoPatchId?: string };

type CommandListener = (cmd: AgentUiCommand) => void;
type ContextListener = (ctx: AgentViewportContext) => void;
type PromptListener = (req: { prompt?: string; state?: FloatingAgentState }) => void;

const commandListeners = new Set<CommandListener>();
const contextListeners = new Set<ContextListener>();
const promptListeners = new Set<PromptListener>();

let currentContext: AgentViewportContext = { route: '/' };
let pendingFeedControl: FeedControlPayload | null = null;
let pendingReaderHeading: string | null = null;

export function getAgentViewportContext(): AgentViewportContext {
  return currentContext;
}

export function updateAgentViewportContext(partial: Partial<AgentViewportContext>): void {
  currentContext = { ...currentContext, ...partial };
  for (const listener of contextListeners) {
    listener(currentContext);
  }
}

export function subscribeAgentContext(listener: ContextListener): () => void {
  contextListeners.add(listener);
  listener(currentContext);
  return () => {
    contextListeners.delete(listener);
  };
}

export function dispatchAgentUiCommand(cmd: AgentUiCommand): void {
  if (cmd.type === 'feed_control') {
    pendingFeedControl = { ...(pendingFeedControl ?? {}), ...cmd.payload };
  }
  if (cmd.type === 'open_paper' && cmd.headingId) {
    pendingReaderHeading = cmd.headingId;
  }
  if (cmd.type === 'reader_control' && cmd.payload.headingId) {
    pendingReaderHeading = cmd.payload.headingId;
  }
  for (const listener of commandListeners) {
    listener(cmd);
  }
}

export function consumePendingFeedControl(): FeedControlPayload | null {
  const next = pendingFeedControl;
  pendingFeedControl = null;
  return next;
}

export function consumePendingReaderHeading(): string | null {
  const next = pendingReaderHeading;
  pendingReaderHeading = null;
  return next;
}

export function subscribeAgentUiCommands(listener: CommandListener): () => void {
  commandListeners.add(listener);
  return () => {
    commandListeners.delete(listener);
  };
}

export function requestFloatingAgent(req: { prompt?: string; state?: FloatingAgentState }): void {
  for (const listener of promptListeners) {
    listener(req);
  }
}

export function subscribeFloatingAgentRequests(listener: PromptListener): () => void {
  promptListeners.add(listener);
  return () => {
    promptListeners.delete(listener);
  };
}
