// node:test reporter that writes the same corpus evidence document the browser
// suite used to produce (tmp/corpus-results.json). It listens to the streamed
// test events from every spec file and aggregates them once.
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export default async function* corpusReporter(source) {
  const results = [];
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const data = event.data;
    const title = typeof data?.name === 'string' ? data.name : '';
    // Ignore the file-level result entries; keep named tests only.
    if (!title || title.endsWith('.js') || title.endsWith('.spec')) continue;
    results.push({
      title,
      status: event.type === 'test:pass' ? 'passed' : 'failed',
      durationMs: typeof data?.duration_ms === 'number' ? data.duration_ms : 0,
    });
  }
  try {
    const corpusModule = await import(pathToFileURL(path.resolve('build/browser/corpus.js')).href);
    const corpus = corpusModule.corpus;
    const variantState = corpusModule.variantState;
    const variants = corpus.flatMap((row) => row.variants.map((variant) => {
      const key = `${row.id}/${variant}`;
      const observed = results.filter((entry) => entry.title === `behavior: ${key}`);
      const outcome = observed.length > 1 ? 'invalid-duplicate-result' : (observed[0]?.status ?? 'not-run');
      return {
        id: row.id, variant, acceptanceOwner: row.acceptanceOwner,
        supportingOwners: row.supportingOwners, execution: variantState(row.id, variant), outcome,
        requiredOutcome: row.requiredOutcome, forbiddenOutcome: row.forbiddenOutcome,
      };
    }));
    const suiteFailed = results.some((entry) => entry.status === 'failed');
    const report = {
      schema: 'passsman-corpus-evidence/1',
      generatedAt: new Date().toISOString(),
      suiteOutcome: suiteFailed ? 'failed' : 'passed',
      scope: 'synthetic-fixture-and-extension-harness; production feature acceptance is separate',
      scenarioCount: corpus.length,
      variantCount: variants.length,
      plannedVariants: variants.filter((variant) => variant.execution === 'planned').length,
      executableVariants: variants.filter((variant) => variant.execution === 'executable').length,
      observedBehaviorPasses: variants.filter((variant) => variant.execution === 'executable' && variant.outcome === 'passed').length,
      observedTests: results.length,
      passedTests: results.filter((entry) => entry.status === 'passed').length,
      failedTests: results.filter((entry) => entry.status === 'failed').length,
      infrastructure: results.filter((entry) => entry.title.startsWith('infrastructure:')),
      additionalChecks: results.filter((entry) => !entry.title.startsWith('infrastructure:') && !entry.title.startsWith('behavior:')),
      variants,
    };
    await mkdir(path.resolve('tmp'), { recursive: true });
    await writeFile(path.resolve('tmp/corpus-results.json'), `${JSON.stringify(report, null, 2)}\n`);
  } catch { /* the report is best effort; the test exit status is authoritative */ }
}
