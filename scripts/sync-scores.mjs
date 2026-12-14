#!/usr/bin/env node
/**
 * Manual score sync for dsh-cost-balance.
 *
 *   node scripts/sync-scores.mjs          full sync
 *   node scripts/sync-scores.mjs --check  sync only when the configured model list changed
 *   node scripts/sync-scores.mjs --help
 *
 * The plugin's host half also runs this automatically (see README); the CLI is
 * for manual runs and for users who prefer a scheduled task.
 */

import { checkNewModels, resolvePaths, runScoreSync } from '../lib/score-sync.js'

const mode = process.argv[2]

if (mode === '--help' || mode === '-h') {
  console.log([
    'sync-scores.mjs — refresh BenchGecko capability scores',
    '',
    '  node scripts/sync-scores.mjs          full sync',
    '  node scripts/sync-scores.mjs --check  fetch only when the configured model list changed',
    '',
    'Scores are written to $DSH_HOME/storages/cost-balance/scores.json.',
  ].join('\n'))
} else {
  const paths = resolvePaths()
  if (mode === '--check') {
    const diff = checkNewModels(paths)
    if (!diff.changed) {
      console.log(`[check] no new models (${diff.current.length} configured); nothing to do`)
      process.exit(0)
    }
    console.log(`[check] model list changed (${diff.previous.length} -> ${diff.current.length}); refreshing scores`)
  }
  runScoreSync({ paths })
    .then((result) => {
      console.log(`wrote ${result.found}/${result.total} scores to ${paths.scores}`)
    })
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
}
