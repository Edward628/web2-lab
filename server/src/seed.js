// The ParkingLot seed: the project, its dev / prod environments, one SDK key each
// (128 random bits, Q-029), the reserve-button-color experiment (blue / green
// 50/50, metric reserve_click) and three boolean demo flags. Idempotent: when
// ParkingLot exists, only missing demo flags are added (then each environment's
// config_version + 1, D-010); nothing existing changes, and the existing keys are
// returned. No audit rows (D-022: seeded flags have no audit date).
import { randomBytes } from 'node:crypto';

const PROJECT = 'ParkingLot';
const FLAG_KEY = 'reserve-button-color';
const METRIC = 'reserve_click';
const SETTINGS = {
  enabled: true,
  default: 'blue',
  rules: [],
  variants: [
    { value: 'blue', from: 0, to: 50 },
    { value: 'green', from: 50, to: 100 },
  ],
};
// Boolean demo flags, the same in dev and prod: rollout N% = [{true, 0, N}] (C-001).
const DEMO_FLAGS = [
  { key: 'new-checkout', enabled: true, rollout: 30 },
  { key: 'dark-mode', enabled: false, rollout: 100 },
  { key: 'parking-recommendations', enabled: true, rollout: 100 },
];

// Adds the demo flags missing from the project, in the caller's transaction. A flag
// that exists is left as it is (the admin may have changed it); a seed running at the
// same time waits on the unique (project_id, key) and adds nothing. With `bump`, each
// environment's config_version + 1 when at least one flag was added (D-010).
async function addDemoFlags(client, projectId, { bump }) {
  const envs = (await client.query('SELECT id FROM environments WHERE project_id = $1 ORDER BY id', [projectId])).rows;
  let added = 0;
  for (const demo of DEMO_FLAGS) {
    const flag = await client.query(
      `INSERT INTO flags (project_id, key, type) VALUES ($1, $2, 'boolean')
       ON CONFLICT (project_id, key) DO NOTHING RETURNING id`,
      [projectId, demo.key],
    );
    if (flag.rowCount === 0) continue;
    added++;
    for (const env of envs) {
      await client.query(
        `INSERT INTO flag_environments (flag_id, environment_id, enabled, "default", rules, variants)
         VALUES ($1, $2, $3, 'false', '[]', $4)`,
        [flag.rows[0].id, env.id, demo.enabled, JSON.stringify([{ value: true, from: 0, to: demo.rollout }])],
      );
    }
  }
  if (bump && added > 0) {
    await client.query('UPDATE environments SET config_version = config_version + 1 WHERE project_id = $1', [projectId]);
  }
}

// → { dev, prod }: the SDK key of each environment.
export async function seedParkingLot(pool) {
  const client = await pool.connect();
  let released = false;
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT e.name, k.key
         FROM projects p
         JOIN environments e ON e.project_id = p.id
         JOIN sdk_keys k ON k.environment_id = e.id
        WHERE p.name = $1
        ORDER BY k.created_at, k.key`,
      [PROJECT],
    );
    if (existing.rowCount > 0) {
      const project = await client.query('SELECT id FROM projects WHERE name = $1', [PROJECT]);
      await addDemoFlags(client, project.rows[0].id, { bump: true });
      await client.query('COMMIT');
      const keys = {};
      for (const r of existing.rows) keys[r.name] ??= r.key;
      return { dev: keys.dev, prod: keys.prod };
    }

    // A seed running at the same time may have just created it: this insert waits for
    // that one to commit, inserts nothing, and the next try returns its keys.
    const project = await client.query(
      'INSERT INTO projects (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING id',
      [PROJECT],
    );
    if (project.rowCount === 0) {
      await client.query('ROLLBACK');
      client.release();
      released = true;
      return seedParkingLot(pool);
    }
    const projectId = project.rows[0].id;
    const flag = await client.query(
      `INSERT INTO flags (project_id, key, type) VALUES ($1, $2, 'multivariate') RETURNING id`,
      [projectId, FLAG_KEY],
    );
    const flagId = flag.rows[0].id;

    const keys = {};
    for (const name of ['dev', 'prod']) {
      const env = await client.query(
        'INSERT INTO environments (project_id, name) VALUES ($1, $2) RETURNING id',
        [projectId, name],
      );
      const envId = env.rows[0].id;
      keys[name] = randomBytes(16).toString('hex');
      await client.query('INSERT INTO sdk_keys (key, environment_id) VALUES ($1, $2)', [keys[name], envId]);
      await client.query(
        `INSERT INTO flag_environments (flag_id, environment_id, enabled, "default", rules, variants)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          flagId,
          envId,
          SETTINGS.enabled,
          JSON.stringify(SETTINGS.default),
          JSON.stringify(SETTINGS.rules),
          JSON.stringify(SETTINGS.variants),
        ],
      );
      await client.query('INSERT INTO experiments (flag_id, environment_id, metric) VALUES ($1, $2, $3)', [
        flagId,
        envId,
        METRIC,
      ]);
    }
    await addDemoFlags(client, projectId, { bump: false });
    await client.query('COMMIT');
    return { dev: keys.dev, prod: keys.prod };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (!released) client.release();
  }
}
