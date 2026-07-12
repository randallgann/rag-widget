/**
 * check-knowledge-contexts.ts — the KC-19 post-deploy invariant gate.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 🔴 READ-ONLY. THIS SCRIPT REPORTS AND NEVER MUTATES.
 * It issues three SELECTs and prints a report. There is no repair flag, and adding one is
 * out of contract: every repair here moves data or rewrites a name that points at live
 * vectors, and that is a human's decision (D-07). If you find yourself wanting `--fix`,
 * write a reviewed migration instead.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * WHEN THE OPERATOR RUNS IT
 *   After the api-service init container has applied migrations 013 and 014, against the
 *   same database the api-service uses:
 *
 *       npx ts-node scripts/check-knowledge-contexts.ts
 *
 *   EXPECTED PRODUCTION RESULT (see 24-PROD-DRYRUN.md — 4 channels, 0 widgets,
 *   0 content sources):
 *
 *       contexts: 4   channels: 4 (4 linked)   widgets: 0 (0 linked)
 *       violations: 0
 *
 * EXIT CODES (so it works as a deploy gate)
 *   0 — zero violations (infos may still be printed; they never fail the gate)
 *   1 — one or more violations
 *   2 — the check could not run (DB unreachable, etc.)
 *
 * SCALE NOTE (T-24-19): the three reads are unpaged. Prod is 4 channels / 0 widgets and this
 * is operator-invoked, never on a request path. If these tables grow to the point where a full
 * scan matters, page the reads — the evaluator is already a pure function over a snapshot, so
 * only the loader below would change.
 *
 * The rules live in src/services/context/knowledgeContextInvariants.ts (pure, unit-tested).
 * This file is only the loader + the printer.
 */

import * as path from 'path';
import * as dotenv from 'dotenv';

// Load environment from the project root .env (if present) before the models read process.env.
dotenv.config({ path: path.join(__dirname, '..', '.env') });

import sequelize from '../src/config/db';
import KnowledgeContext from '../src/db/models/KnowledgeContext';
import Channel from '../src/db/models/Channel';
import Widget from '../src/db/models/Widget';
import {
  evaluateInvariants,
  ContextSnapshot,
  InvariantFinding,
  InvariantReport,
} from '../src/services/context/knowledgeContextInvariants';

const BANNER = 'READ-ONLY — this script reports and never mutates.';

/** Three plain SELECTs. Exactly the snapshot columns, nothing else. */
async function loadSnapshot(): Promise<ContextSnapshot> {
  const contexts = await KnowledgeContext.findAll({
    attributes: ['id', 'userId', 'contextId', 'origin'],
    raw: true,
  });

  const channels = await Channel.findAll({
    attributes: ['id', 'userId', 'knowledgeContextId', 'contextId', 'qdrantCollectionName', 'status'],
    raw: true,
  });

  const widgets = await Widget.findAll({
    attributes: [
      'id',
      'userId',
      'channelId',
      'knowledgeContextId',
      'qdrantCollectionName',
      'isDemo',
      'status',
    ],
    raw: true,
  });

  return {
    contexts: contexts.map((c) => ({
      id: c.id,
      userId: c.userId,
      contextId: c.contextId,
      origin: c.origin,
    })),
    channels: channels.map((c) => ({
      id: c.id,
      userId: c.userId,
      knowledgeContextId: c.knowledgeContextId ?? null,
      contextId: c.contextId ?? null,
      qdrantCollectionName: c.qdrantCollectionName ?? null,
      status: String(c.status),
    })),
    widgets: widgets.map((w) => ({
      id: w.id,
      userId: w.userId ?? null,
      channelId: w.channelId ?? null,
      knowledgeContextId: w.knowledgeContextId ?? null,
      qdrantCollectionName: w.qdrantCollectionName ?? null,
      isDemo: Boolean(w.isDemo),
      status: String(w.status),
    })),
  };
}

/** Group findings by code so a report reads as "what is wrong", not "which row is loud". */
function printGrouped(title: string, findings: InvariantFinding[]): void {
  if (findings.length === 0) {
    return;
  }
  const byCode = new Map<string, InvariantFinding[]>();
  for (const f of findings) {
    byCode.set(f.code, [...(byCode.get(f.code) ?? []), f]);
  }

  console.log(`\n${title} (${findings.length})`);
  console.log('─'.repeat(78));
  for (const [code, group] of [...byCode.entries()].sort()) {
    console.log(`\n  ${code}  ×${group.length}`);
    for (const f of group) {
      console.log(`    - ${f.entity} ${f.id}`);
      console.log(`      ${f.detail}`);
    }
  }
}

function printReport(report: InvariantReport): void {
  const { counts } = report;
  console.log('\nCOUNTS');
  console.log('─'.repeat(78));
  console.log(`  knowledge_contexts : ${counts.contexts}`);
  console.log(`  channels           : ${counts.channels} (${counts.channelsLinked} linked)`);
  console.log(`  widgets            : ${counts.widgets} (${counts.widgetsLinked} linked)`);

  printGrouped('VIOLATIONS', report.violations);
  printGrouped('INFO (never fails the gate)', report.infos);

  console.log('');
  console.log('─'.repeat(78));
  console.log(
    report.ok
      ? `RESULT: OK — zero violations (${report.infos.length} info).`
      : `RESULT: ${report.violations.length} VIOLATION(S). Nothing was changed — repair is a human's decision (D-07).`,
  );
}

async function main(): Promise<void> {
  console.log('');
  console.log('='.repeat(78));
  console.log(`KC-19 knowledge-context invariant check — ${BANNER}`);
  console.log('='.repeat(78));

  const snapshot = await loadSnapshot();
  const report = evaluateInvariants(snapshot);
  printReport(report);

  await sequelize.close();
  process.exit(report.ok ? 0 : 1);
}

main().catch(async (error: any) => {
  console.error('\nFAILED to run the invariant check (nothing was changed):');
  console.error(error?.message ?? error);
  try {
    await sequelize.close();
  } catch {
    // best effort — we are already exiting
  }
  process.exit(2);
});
