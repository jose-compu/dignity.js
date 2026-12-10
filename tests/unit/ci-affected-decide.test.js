const { execSync } = require('child_process');
const path = require('path');

const script = path.join(__dirname, '../../scripts/ci-affected-decide.sh');

function decide(env) {
  const out = execSync(`bash ${JSON.stringify(script)}`, {
    cwd: path.join(__dirname, '../..'),
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  const parsed = {};
  for (const line of out.split('\n')) {
    const m = line.match(/^([a-z_]+)=(.*)$/);
    if (m) {
      parsed[m[1]] = m[2];
    }
  }
  return parsed;
}

describe('ci-affected-decide.sh', () => {
  test('workflow_dispatch requests full coverage suite', () => {
    const result = decide({ CI_DECIDE_EVENT: 'workflow_dispatch' });
    expect(result.coverage).toBe('true');
    expect(result.jest_mode).toBe('full');
    expect(JSON.parse(result.node_versions)).toEqual(['18.x', '20.x', '22.x']);
  });

  test('scheduled quiet skips expensive work', () => {
    const result = decide({ CI_DECIDE_EVENT: 'schedule', CI_DECIDE_SCHEDULE_QUIET: 'true' });
    expect(result.schedule_quiet).toBe('true');
    expect(result.jest_mode).toBe('skip');
  });

  test('publish decision includes diff_base tag when prior release exists', () => {
    const result = decide({ CI_DECIDE_EVENT: 'publish' });
    expect(result.jest_mode).toMatch(/^(full|affected)$/);
    if (result.jest_mode === 'affected') {
      expect(result.coverage).toBe('false');
      expect(result.diff_base).toMatch(/^v\d/);
    }
  });
});