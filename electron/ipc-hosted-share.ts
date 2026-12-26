import { collectHostedShareArtifacts, hostedPngDimensionsAreSafe } from './hosted-share-artifacts.js';
import { workflowBundleNumber, workflowSessionId } from './ipc-contracts.js';
import { nativeImage } from 'electron';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { planHostedShares, hostedShareSummary } from './hosted-share-plan.js';
import { NativeWorkflowError } from './workflow-errors.js';
import type { IpcRouter } from './ipc-router.js';
import type { IpcHost } from './main.js';

export function registerHostedShareIpc(router: IpcRouter, host: IpcHost): void {
  const { handleWorkflow } = router;
  // Uploads and revocations wait on the share service for up to a minute. They keep their
  // own order here instead of the filesystem queue, so project and recovery saves never
  // wait behind a request. The client serialises its local history and receipt files.
  const network = router.lane();
  const normalizePng = (dataBase64: string) => {
    const image = nativeImage.createFromBuffer(Buffer.from(dataBase64, 'base64'));
    if (image.isEmpty()) return undefined;
    const size = image.getSize();
    return {
      width: size.width,
      height: size.height,
      dataBase64: hostedPngDimensionsAreSafe(size.width, size.height) ? image.toPNG().toString('base64') : '',
    };
  };
  const queuedCreates = new Map<string, Set<{ cancelled: boolean }>>();
  let planGeneration = 0;
  let prepared:
    | { id: string; sessionId: string; numbers: string; parts: Awaited<ReturnType<typeof planHostedShares>> }
    | undefined;
  handleWorkflow('workflow:hosted-share:plan', async (_event, ...args) => {
    const [input] = z
      .tuple([
        z
          .object({
            sessionId: workflowSessionId,
            bundleNumbers: z.array(workflowBundleNumber).min(1).max(999),
          })
          .strict(),
      ])
      .parse(args);
    const generation = ++planGeneration;
    prepared = undefined;
    const parts = await planHostedShares(
      host.promptBundleWorkflow!,
      input.sessionId,
      input.bundleNumbers,
      normalizePng,
    );
    if (generation !== planGeneration)
      throw new NativeWorkflowError('session-cancelled', 'A newer share plan replaced this request.');
    const id = randomUUID();
    prepared = { id, sessionId: input.sessionId, numbers: JSON.stringify(input.bundleNumbers), parts };
    return { planId: id, parts: parts.map(hostedShareSummary) };
  });
  handleWorkflow('workflow:hosted-share:pair', async (_event, ...args) => {
    z.tuple([]).parse(args);
    await host.hostedShareClient!.openPairing();
  });
  handleWorkflow('workflow:hosted-share:create', async (_event, ...args) => {
    const [input] = z
      .tuple([
        z
          .object({
            requestId: z.string().uuid(),
            pairingToken: z.string().max(512),
            senderName: z.string().max(256).optional(),
            sessionId: workflowSessionId,
            bundleNumbers: z.array(workflowBundleNumber).min(1).max(999),
            planId: z.string().uuid().optional(),
            partIndex: z.number().int().min(0).max(9999).optional(),
            includeArchive: z.boolean(),
            expiresInDays: z.number().int().min(1).max(30),
          })
          .strict(),
      ])
      .parse(args);
    // One upload at a time: a repeated or retried request waits for the earlier attempt
    // to settle instead of racing it against the same pending receipt.
    const queued = { cancelled: false };
    const requests = queuedCreates.get(input.requestId) ?? new Set();
    // An attempt still ahead of this one may commit, so only a first attempt is known to be unsent.
    const firstAttempt = requests.size === 0;
    requests.add(queued);
    queuedCreates.set(input.requestId, requests);
    const checkCancelled = async () => {
      if (!queued.cancelled) return;
      const unsent =
        firstAttempt && !(await host.hostedShareClient!.hasPending(input.requestId).catch(() => true));
      throw new NativeWorkflowError(
        'session-cancelled',
        'Hosted share upload cancelled.',
        true,
        unsent ? { requestMayHaveCommitted: false } : undefined,
      );
    };
    return network(async () => {
      await checkCancelled();
      if (input.planId !== undefined || input.partIndex !== undefined) {
        if (
          !prepared ||
          prepared.id !== input.planId ||
          prepared.sessionId !== input.sessionId ||
          prepared.numbers !== JSON.stringify(input.bundleNumbers) ||
          input.partIndex === undefined ||
          !prepared.parts[input.partIndex]
        )
          throw new NativeWorkflowError(
            'invalid-input',
            'This share plan is unavailable. Go back and reopen Share online.',
          );
        return host.hostedShareClient!.create(input, prepared.parts[input.partIndex]);
      }
      // Committed artifacts are read inside the filesystem queue; only the upload leaves it.
      const artifacts = await router.enqueue(() =>
        collectHostedShareArtifacts(
          host.promptBundleWorkflow!,
          input.sessionId,
          input.bundleNumbers,
          normalizePng,
        ),
      );
      await checkCancelled();
      return host.hostedShareClient!.create(input, artifacts);
    }).finally(() => {
      requests.delete(queued);
      if (!requests.size) queuedCreates.delete(input.requestId);
    });
  });
  handleWorkflow('workflow:hosted-share:cancel', async (_event, ...args) => {
    const [input] = z.tuple([z.object({ requestId: z.string().uuid() }).strict()]).parse(args);
    for (const queued of queuedCreates.get(input.requestId) ?? []) queued.cancelled = true;
    await host.hostedShareClient!.cancel(input.requestId);
  });
  handleWorkflow('workflow:hosted-share:list', async (_event, ...args) => {
    z.tuple([]).parse(args);
    return host.hostedShareClient!.list();
  });
  handleWorkflow('workflow:hosted-share:recovery-warning:dismiss', async (_event, ...args) => {
    const [input] = z
      .tuple([z.object({ id: z.string().regex(/^recovery:[a-f0-9]{64}$/) }).strict()])
      .parse(args);
    await host.hostedShareClient!.dismissRecoveryWarning(input.id);
  });
  handleWorkflow('workflow:hosted-share:revoke', async (_event, ...args) => {
    const [input] = z.tuple([z.object({ id: z.string().min(1).max(200) }).strict()]).parse(args);
    return network(() => host.hostedShareClient!.revoke(input.id));
  });
}
