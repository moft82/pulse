import { randomUUID } from "node:crypto";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "./adapters/adapter";

type PaseoApi = PluginHookContext["paseo"];

export const CONTINUED_FROM_LABEL = "paseo-pulse.continued-from";

const MAX_TRANSCRIPT = 40_000;
const MAX_FIRST_MESSAGE = 6_000;

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`;
}

function describeTool(item: Extract<AgentTimelineItem, { type: "tool_call" }>): string {
  const detail = item.detail;
  const failed = item.status === "failed" ? " (failed)" : "";
  switch (detail.type) {
    case "shell": {
      const exit = detail.exitCode === undefined || detail.exitCode === null ? "" : ` → exit ${detail.exitCode}`;
      return `[ran \`${clip(detail.command, 200)}\`${exit}]`;
    }
    case "read":
      return `[read ${detail.filePath}]`;
    case "edit":
      return `[edited ${detail.filePath}${failed}]`;
    case "write":
      return `[wrote ${detail.filePath}${failed}]`;
    case "search":
      return `[searched: ${clip(detail.query, 120)}]`;
    case "plan":
      return `[plan]\n${clip(detail.text, 2_000)}`;
    default:
      return `[${item.name}${failed}]`;
  }
}

export function buildTranscript(timeline: readonly AgentTimelineItem[], max = MAX_TRANSCRIPT): string {
  const lines: string[] = [];
  let firstUser: string | null = null;
  let todos: string | null = null;
  for (const item of timeline) {
    switch (item.type) {
      case "user_message":
        if (firstUser === null) firstUser = clip(item.text, MAX_FIRST_MESSAGE);
        lines.push(`User: ${item.text.trim()}`);
        break;
      case "assistant_message":
        if (item.text.trim()) lines.push(`Assistant: ${item.text.trim()}`);
        break;
      case "tool_call":
        lines.push(describeTool(item));
        break;
      case "todo":
        todos = item.items.map((task) => `- [${task.completed ? "x" : " "}] ${task.text}`).join("\n");
        break;
      default:
        break;
    }
  }
  let body = lines.join("\n\n");
  if (body.length > max) {
    const tail = body.slice(body.length - max);
    const start = tail.indexOf("\n\n");
    body = `${firstUser ? `User (original request): ${firstUser}\n\n` : ""}[… earlier conversation omitted …]\n\n${
      start >= 0 ? tail.slice(start + 2) : tail
    }`;
  }
  return todos ? `${body}\n\nTask list at the time it stopped:\n${todos}` : body;
}

export function continuationPrompt(transcript: string, why: string, previous = "Codex"): string {
  return [
    `This task is continuing from an earlier ${previous} session that stopped because ${why}.`,
    "The working directory already contains every change that session made. Here is its conversation, oldest first:",
    "",
    "<previous-session>",
    transcript,
    "</previous-session>",
    "",
    "Pick up exactly where it left off. Check the current state of the files and git diff before changing anything, and don't redo finished work.",
  ].join("\n");
}

export function incrementalContinuationPrompt(deltaTranscript: string, why: string, previous = "Codex"): string {
  return [
    `Returning to this continuation tab because ${previous} stopped (${why}).`,
    "Here is the new progress since you last worked on this task:",
    "",
    "<delta-progress>",
    deltaTranscript || "(No new conversation items; inspect the working tree and git diff.)",
    "</delta-progress>",
    "",
    "Inspect the current files and git diff before editing, and continue directly from where the other session left off.",
  ].join("\n");
}

async function defaultModel(paseo: PaseoApi, provider: string): Promise<string | null> {
  try {
    const { models } = await paseo.providers.listModels(provider);
    return (models?.find((entry) => entry.isDefault) ?? models?.[0])?.id ?? null;
  } catch {
    return null;
  }
}

export interface Continuation {
  agentId: string;
  title: string;
  reused: boolean;
  handoffCount: number;
  workspaceId: string | null;
  provider: string;
  modeId: string | null;
}

export interface ContinuationTarget {
  provider: string;
  label: string;
  modeId?: string;
}

export interface ReuseCandidate {
  agentId: string;
  lastHandoffCount: number;
}

/**
 * Continues a task on another account or provider. When `reuse` points to an existing live, idle
 * sibling tab for the same task/account/provider/workspace/mode, sends an incremental progress
 * delta to that tab instead of spawning duplicate tabs.
 */
export async function continueInNewAgent(options: {
  paseo: PaseoApi;
  sourceAgentId: string;
  timeline?: readonly AgentTimelineItem[];
  why: string;
  bind(agentId: string): Promise<void>;
  target?: ContinuationTarget;
  previous?: string;
  reuse?: ReuseCandidate | null;
}): Promise<Continuation> {
  const { paseo, sourceAgentId } = options;
  const refreshed = await paseo.agents.ref(sourceAgentId).refresh();
  const source = refreshed?.agent;
  if (!source) throw new Error("The original agent is no longer available.");

  let timeline = options.timeline;
  if (!timeline) {
    const page = await paseo.agents.ref(sourceAgentId).timeline.refetch({ direction: "tail", limit: 500 });
    timeline = page.entries.map((entry) => entry.item);
  }

  const { target } = options;
  const provider = target?.provider ?? source.provider;
  const resolvedModeId = target ? (target.modeId ?? null) : (source.currentModeId ?? null);

  // Attempt tab reuse before creating a brand-new tab to prevent tab sprawl on repeated failovers.
  if (options.reuse && options.reuse.agentId !== sourceAgentId) {
    const existing = await paseo.agents.ref(options.reuse.agentId).refresh().catch(() => null);
    const dest = existing?.agent;
    if (dest && dest.status !== "running" && dest.status !== "closed" && dest.provider === provider) {
      const startIndex = Math.min(options.reuse.lastHandoffCount, timeline.length);
      const deltaSlice = timeline.slice(startIndex);
      const deltaTranscript = buildTranscript(deltaSlice.length > 0 ? deltaSlice : timeline.slice(-20));
      await paseo.agents
        .ref(dest.id)
        .send(incrementalContinuationPrompt(deltaTranscript, options.why, options.previous));
      return {
        agentId: dest.id,
        title: dest.title?.trim() || "Continued task",
        reused: true,
        handoffCount: timeline.length,
        workspaceId: dest.workspaceId ?? source.workspaceId ?? null,
        provider,
        modeId: resolvedModeId,
      };
    }
  }

  const model = target
    ? await defaultModel(paseo, provider)
    : (source.model ?? source.runtimeInfo?.model ?? (await defaultModel(paseo, provider)));
  if (!model) throw new Error(`Couldn't tell which ${provider} model to use for the new agent.`);

  const agentId = randomUUID();
  await options.bind(agentId);
  const title = target
    ? `${source.title?.trim() || "Task"} (continued on ${target.label})`
    : `${source.title?.trim() || "Task"} (continued)`;
  const config = target
    ? { provider: `${provider}/${model}`, ...(target.modeId ? { modeId: target.modeId } : {}) }
    : {
        provider: `${provider}/${model}`,
        ...(source.currentModeId ? { modeId: source.currentModeId } : {}),
        ...(source.thinkingOptionId ? { thinkingOptionId: source.thinkingOptionId } : {}),
      };
  const request = {
    agentId,
    config,
    title,
    prompt: continuationPrompt(buildTranscript(timeline), options.why, options.previous),
    labels: { [CONTINUED_FROM_LABEL]: sourceAgentId },
  };
  if (source.workspaceId) await paseo.workspaces.ref(source.workspaceId).agents.create(request);
  else await paseo.agents.create({ ...request, cwd: source.cwd });
  return {
    agentId,
    title,
    reused: false,
    handoffCount: timeline.length,
    workspaceId: source.workspaceId ?? null,
    provider,
    modeId: resolvedModeId,
  };
}
