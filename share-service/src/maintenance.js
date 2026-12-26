import fsp from 'node:fs/promises';
import path from 'node:path';

export async function directorySize(directory) {
  let total = 0;
  let entries;
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await directorySize(entryPath);
    else if (entry.isFile()) {
      try {
        total += (await fsp.stat(entryPath)).size;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  return total;
}

export async function reconcileArtifacts({ db, config, now = Date.now() }) {
  const activeIds = new Set(
    db
      .prepare('SELECT id FROM shares')
      .all()
      .map((row) => row.id),
  );
  const entries = await fsp.readdir(config.uploadsDir, { withFileTypes: true });
  let deletedDirectories = 0;
  const cutoff = now - config.cleanupGraceMs;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const isStagingName = entry.name.startsWith('.staging-');
    const id = isStagingName ? entry.name.slice('.staging-'.length) : entry.name;
    if (activeIds.has(id) && !isStagingName) continue;
    // Reserved uploads are only removed below, after their reservation is claimed.
    if (db.prepare('SELECT 1 FROM staging_uploads WHERE id = ?').get(id)) continue;
    const stats = await fsp.stat(path.join(config.uploadsDir, entry.name)).catch((error) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stats || stats.mtimeMs > cutoff) continue;
    if (db.prepare('SELECT id FROM shares WHERE id = ?').get(id)) continue;
    await fsp.rm(path.join(config.uploadsDir, entry.name), { recursive: true, force: true });
    deletedDirectories += 1;
  }
  let deletedReservations = 0;
  const expired = db.prepare('SELECT id FROM staging_uploads WHERE created_at <= ?').all(cutoff);
  for (const staging of expired) {
    const artifacts = [`.staging-${staging.id}`, staging.id].map((name) =>
      path.join(config.uploadsDir, name),
    );
    const stats = await Promise.all(
      artifacts.map((artifact) =>
        fsp.stat(artifact).catch((error) => {
          if (error.code === 'ENOENT') return undefined;
          throw error;
        }),
      ),
    );
    if (stats.some((stat) => stat && stat.mtimeMs > cutoff)) continue;
    // Claim the reservation first. A writer can only commit while it still owns this row, so
    // whoever deletes it owns the files.
    const claimed = db
      .prepare('DELETE FROM staging_uploads WHERE id = ? AND NOT EXISTS (SELECT 1 FROM shares WHERE id = ?)')
      .run(staging.id, staging.id).changes;
    if (claimed !== 1) continue;
    deletedReservations += 1;
    for (const [index, artifact] of artifacts.entries()) {
      await fsp.rm(artifact, { recursive: true, force: true });
      if (stats[index]) deletedDirectories += 1;
    }
  }
  return { deletedDirectories, deletedReservations };
}

export async function cleanupExpired({ db, config, now = Date.now() }) {
  const cutoff = now - config.cleanupGraceMs;
  const records = db
    .prepare(
      `
    SELECT id FROM shares
    WHERE expires_at <= ?
       OR (revoked_at IS NOT NULL AND revoked_at <= ?)
  `,
    )
    .all(cutoff, cutoff);
  let deletedShares = 0;
  let failedShares = 0;
  for (const record of records) {
    try {
      await fsp.rm(path.join(config.uploadsDir, record.id), { recursive: true, force: true });
      db.prepare('DELETE FROM shares WHERE id = ?').run(record.id);
      deletedShares += 1;
    } catch (error) {
      failedShares += 1;
      console.error(`Cleanup failed for share ${record.id}:`, error);
    }
  }
  const deletedPairings = db.prepare('DELETE FROM pairings WHERE expires_at <= ?').run(cutoff).changes;
  return { deletedShares, failedShares, deletedPairings };
}
