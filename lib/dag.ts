import { runCollector, type CollectorResult, type SourceId } from './collector';
import { toSourceStatus, type SourceStatus } from './facts';

/**
 * Declarative dependency-driven collector runner.
 *
 * Replaces fixed barrier waves with per-node dependency scheduling: root collectors (`dns`, `rdap`,
 * `pricing`, `checkmail`) start immediately at `t = 0`, and downstream collectors launch the instant
 * their own inputs settle (`mail`, `site` and `signup` as soon as `dns` answers; `whois` as soon as
 * `rdap` fails or reports unsupported). A stalling RDAP server no longer holds back `site`, `mail`,
 * `pricing` or `signup`, and a slow site probe no longer holds back `signup`.
 *
 * Every collector returns one uniform envelope `{ facts, sourceUrl?, notice? }`, lifting endpoint URLs
 * and notices onto `CollectorResult` in one place rather than splitting collectors into two wrappers.
 */

export type CollectorEnvelope<T> = {
  facts: T;
  sourceUrl?: string;
  notice?: string;
};

export type SettledMap = Partial<Record<SourceId, CollectorResult<unknown>>>;

export type CollectorNode<T = unknown> = {
  source: SourceId;
  dependsOn: readonly SourceId[];
  /** Return a human-readable reason to skip this collector without executing `run`. */
  skip?: (settled: SettledMap) => string | null;
  /** Default source URL when the collector does not resolve its own endpoint dynamically. */
  sourceUrl?: string;
  /** Evaluated once when the node starts, and handed to both `run` and `runCollector`. */
  timeoutMs?: () => number;
  run: (settled: SettledMap, budgetMs: number) => Promise<CollectorEnvelope<T>>;
};

export type DagRunResult = {
  results: Record<SourceId, CollectorResult<unknown>>;
  /** Statuses in the caller-supplied canonical order, independent of settlement timing. */
  sources: SourceStatus[];
};

function assertAcyclic(nodes: readonly CollectorNode[]): void {
  const byId = new Map<SourceId, CollectorNode>(nodes.map((node) => [node.source, node]));
  const state = new Map<SourceId, 'visiting' | 'visited'>();

  const visit = (id: SourceId) => {
    const current = state.get(id);
    if (current === 'visited') return;
    if (current === 'visiting') {
      throw new Error(`Cycle detected in collector DAG involving "${id}"`);
    }
    const node = byId.get(id);
    if (!node) {
      throw new Error(`Collector DAG references unknown dependency "${id}"`);
    }
    state.set(id, 'visiting');
    for (const dep of node.dependsOn) visit(dep);
    state.set(id, 'visited');
  };

  for (const node of nodes) visit(node.source);
}

async function executeNode(
  node: CollectorNode,
  settled: SettledMap,
): Promise<CollectorResult<unknown>> {
  const skipReason = node.skip?.(settled) ?? null;
  if (skipReason !== null) {
    return { source: node.source, status: 'skipped', reason: skipReason, elapsedMs: 0 };
  }

  const budgetMs = node.timeoutMs?.();
  const raw = await runCollector(
    node.source,
    node.sourceUrl,
    () => node.run(settled, budgetMs ?? 0),
    budgetMs,
  );

  if (raw.status !== 'ok' || !raw.data) {
    return {
      source: raw.source,
      status: raw.status,
      reason: raw.reason,
      elapsedMs: raw.elapsedMs,
      sourceUrl: raw.sourceUrl,
    };
  }

  const envelope = raw.data as CollectorEnvelope<unknown>;
  return {
    source: raw.source,
    status: 'ok',
    data: envelope.facts,
    sourceUrl: envelope.sourceUrl ?? raw.sourceUrl,
    reason: envelope.notice ?? raw.reason,
    elapsedMs: raw.elapsedMs,
  };
}

export async function runCollectorDag(
  nodes: readonly CollectorNode[],
  options: {
    order: readonly SourceId[];
    onSource?: (status: SourceStatus) => void;
  },
): Promise<DagRunResult> {
  assertAcyclic(nodes);

  const byId = new Map<SourceId, CollectorNode>(nodes.map((node) => [node.source, node]));
  const settled: SettledMap = {};
  const promises = new Map<SourceId, Promise<CollectorResult<unknown>>>();

  const emit = (result: CollectorResult<unknown>) => {
    if (!options.onSource) return;
    try {
      options.onSource(toSourceStatus(result));
    } catch {
      // A consumer that has gone away (e.g. a closed stream) must never fail the analysis.
    }
  };

  const schedule = (id: SourceId): Promise<CollectorResult<unknown>> => {
    const existing = promises.get(id);
    if (existing) return existing;

    const node = byId.get(id)!;
    const depPromises = node.dependsOn.map((dep) => schedule(dep));

    const task = (
      depPromises.length === 0
        ? executeNode(node, settled)
        : Promise.all(depPromises).then(() => executeNode(node, settled))
    ).then((result) => {
      settled[id] = result;
      emit(result);
      return result;
    });

    promises.set(id, task);
    return task;
  };

  for (const node of nodes) schedule(node.source);
  await Promise.all(promises.values());

  const results = settled as Record<SourceId, CollectorResult<unknown>>;
  const sources = options.order
    .filter((id) => results[id] !== undefined)
    .map((id) => toSourceStatus(results[id]));

  return { results, sources };
}
