import { ProposalSchema, type Proposal } from './contracts.js';
import type { ModelInterpreterPort } from './ports.js';

export type ScriptedModelEntry =
  | { kind: 'proposal'; proposal: Proposal; usage?: { inputTokens: number; outputTokens: number } }
  | { kind: 'raw'; rawPayload: unknown }
  | { kind: 'error'; error: Error };

export class FakeModelInterpreter implements ModelInterpreterPort {
  private readonly queue: ScriptedModelEntry[] = [];
  readonly observedPrompts: Array<Parameters<ModelInterpreterPort['interpret']>[0]> = [];

  enqueueProposal(
    proposal: Proposal,
    usage: { inputTokens: number; outputTokens: number } = { inputTokens: 1200, outputTokens: 84 }
  ): void {
    this.queue.push({ kind: 'proposal', proposal, usage });
  }

  enqueueRaw(rawPayload: unknown): void {
    this.queue.push({ kind: 'raw', rawPayload });
  }

  enqueueError(error: Error): void {
    this.queue.push({ kind: 'error', error });
  }

  async interpret(
    context: Parameters<ModelInterpreterPort['interpret']>[0]
  ): Promise<{
    proposal: Proposal;
    usage?: { inputTokens: number; outputTokens: number; cachedTokens?: number };
  }> {
    this.observedPrompts.push(context);
    const next = this.queue.shift();
    if (!next) {
      throw new Error(`FakeModelInterpreter queue exhausted for input "${context.userText}"`);
    }
    if (next.kind === 'error') {
      throw next.error;
    }
    if (next.kind === 'raw') {
      const parsed = ProposalSchema.safeParse(next.rawPayload);
      if (!parsed.success) {
        throw new Error(`INVALID_PROPOSAL: ${parsed.error.message}`);
      }
      return { proposal: parsed.data };
    }
    const proposal = ProposalSchema.parse(next.proposal);
    if (next.usage !== undefined) {
      return { proposal, usage: next.usage };
    }
    return { proposal };
  }
}
