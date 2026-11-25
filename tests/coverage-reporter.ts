import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { corpus, variantState } from './corpus.js';

/** Never infer behavior passes from file existence or infrastructure checks. */
export default class CoverageReporter implements Reporter {
  private readonly results: { title: string; status: TestResult['status']; durationMs: number }[] = [];

  onTestEnd(test: TestCase, result: TestResult): void {
    this.results.push({ title: test.title, status: result.status, durationMs: result.duration });
  }

  async onEnd(result: FullResult): Promise<void> {
    const variants = corpus.flatMap((row) => row.variants.map((variant) => {
      const key = `${row.id}/${variant}`;
      const execution = variantState(row.id, variant);
      // Future behavior tests must name one variant exactly; smoke titles cannot match.
      const observed = this.results.filter((entry) => entry.title === `behavior: ${key}`);
      const outcome = observed.length > 1 ? 'invalid-duplicate-result'
        : observed[0]?.status ?? 'not-run';
      return {
        id: row.id, variant, acceptanceOwner: row.acceptanceOwner,
        supportingOwners: row.supportingOwners, execution, outcome,
        requiredOutcome: row.requiredOutcome, forbiddenOutcome: row.forbiddenOutcome,
      };
    }));
    const report = {
      schema: 'passsman-corpus-evidence/1',
      generatedAt: new Date().toISOString(),
      suiteOutcome: result.status,
      scope: 'synthetic-fixture-and-extension-harness; production feature acceptance is separate',
      scenarioCount: corpus.length,
      variantCount: variants.length,
      plannedVariants: variants.filter((variant) => variant.execution === 'planned').length,
      executableVariants: variants.filter((variant) => variant.execution === 'executable').length,
      observedBehaviorPasses: variants.filter((variant) => variant.execution === 'executable' && variant.outcome === 'passed').length,
      observedTests: this.results.length,
      passedTests: this.results.filter((entry) => entry.status === 'passed').length,
      failedTests: this.results.filter((entry) => entry.status === 'failed' || entry.status === 'timedOut').length,
      infrastructure: this.results.filter((entry) => entry.title.startsWith('infrastructure:')),
      // Native, fill, lifecycle and mapping checks remain separate from corpus rows.
      additionalChecks: this.results.filter((entry) => !entry.title.startsWith('infrastructure:') && !entry.title.startsWith('behavior:')),
      variants,
    };
    await mkdir(path.resolve('tmp'), { recursive: true });
    await writeFile(path.resolve('tmp/corpus-results.json'), `${JSON.stringify(report, null, 2)}\n`);
  }
}
