// The same prepared SQL runs in Cloudflare D1 and local SQLite.
export function dashboardStore(env) {
  const db = env.DASHBOARD_DB;
  if (!db) throw Object.assign(new Error('Submission storage is not configured. Please contact the site administrator.'), { status: 503 });
  return {
    // One atomic step: the plan this one replaced inherits this plan's own replacement, then the
    // row is removed. Deleting a current plan therefore brings the plan it replaced back into the
    // counts, and deleting a plan in the middle of a chain keeps the chain intact.
    deleteSubmission: id => db.batch([
      db.prepare('UPDATE submissions SET superseded_by = (SELECT superseded_by FROM submissions WHERE id = ?) WHERE superseded_by = ?').bind(id, id),
      db.prepare('DELETE FROM submissions WHERE id = ?').bind(id),
    ]),
    deleteFeedback: id => db.prepare('DELETE FROM feedback WHERE id = ?').bind(id).run(),
    setting: key => db.prepare('SELECT value FROM site_settings WHERE key = ?').bind(key).first(),
    setSetting: (key, value) => db.prepare('INSERT INTO site_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run(),
    feedbackById: id => db.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first(),
    createFeedback: row => db.prepare('INSERT OR IGNORE INTO feedback(id, submitted_at, helpful, comment) VALUES (?, ?, ?, ?)').bind(row.id, row.submitted_at, row.helpful, row.comment).run(),
    feedback: async (from, to) => (await db.prepare('SELECT * FROM feedback WHERE submitted_at >= ? AND submitted_at < ? ORDER BY submitted_at DESC, id DESC').bind(from, to).all()).results,
    reviewFeedback: (id, status) => db.prepare('UPDATE feedback SET status = ? WHERE id = ?').bind(status, id).run(),
    user: id => db.prepare('SELECT * FROM staff_users WHERE id = ?').bind(id).first(),
    userByEmail: email => db.prepare('SELECT * FROM staff_users WHERE email = ? COLLATE NOCASE').bind(email).first(),
    users: async () => (await db.prepare('SELECT id, name, email, role, active, created_at FROM staff_users ORDER BY created_at DESC').all()).results,
    createUser: user => db.prepare('INSERT INTO staff_users (id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(user.id, user.name, user.email, user.role, user.password_hash, user.created_at).run(),
    updateUser: user => db.prepare('UPDATE staff_users SET role = ?, active = ?, password_hash = ?, session_version = session_version + 1 WHERE id = ?').bind(user.role, user.active, user.password_hash, user.id).run(),
    submission: id => db.prepare('SELECT * FROM submissions WHERE id = ?').bind(id).first(),
    createSubmission: row => db.prepare('INSERT OR IGNORE INTO submissions (id, submitted_at, catalog_version, reduction, snapshot, network_hash, area, superseded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(row.id, row.submitted_at, row.catalog_version, row.reduction, row.snapshot, row.network_hash ?? null, row.area ?? null, row.superseded_by ?? null).run(),
    // One atomic step: insert unless the id exists or the network reached its cap since `since`,
    // then mark the browser's earlier plan as replaced, but only if this request inserted the row
    // (the new row carries this request's own server timestamp).
    // Resolves to { inserted, replaced }.
    saveSubmission: async (row, { replaces = null, since, limit }) => {
      const insert = db.prepare(`INSERT OR IGNORE INTO submissions (id, submitted_at, catalog_version, reduction, snapshot, network_hash, area)
        SELECT ?, ?, ?, ?, ?, ?, ? WHERE ? IS NULL OR (SELECT COUNT(*) FROM submissions WHERE network_hash = ? AND submitted_at >= ?) < ?`)
        .bind(row.id, row.submitted_at, row.catalog_version, row.reduction, row.snapshot, row.network_hash, row.area, row.network_hash, row.network_hash, since, limit);
      const supersede = replaces && db.prepare('UPDATE submissions SET superseded_by = ? WHERE id = ? AND id <> ? AND superseded_by IS NULL AND EXISTS (SELECT 1 FROM submissions WHERE id = ? AND submitted_at = ?)')
        .bind(row.id, replaces, row.id, row.id, row.submitted_at);
      const [inserted, replaced] = await db.batch(supersede ? [insert, supersede] : [insert]);
      return { inserted: inserted.meta.changes > 0, replaced: Boolean(replaced?.meta.changes) };
    },
    replacedBy: id => db.prepare('SELECT id FROM submissions WHERE superseded_by = ? LIMIT 1').bind(id).first(),
    // The timestamp of the plan whose 24-hour expiry frees a place under the cap.
    networkWindow: (hash, since, limit) => db.prepare('SELECT submitted_at FROM submissions WHERE network_hash = ? AND submitted_at >= ? ORDER BY submitted_at DESC LIMIT 1 OFFSET ?').bind(hash, since, limit - 1).first(),
    // active_network_plans counts the plans from the same network that have not been replaced, so a
    // browser replacing its own plan never looks like a shared network. A NULL hash matches nothing
    // and is reported as null by the API.
    submissions: async (from, to) => (await db.prepare(`SELECT s.*,
        (SELECT COUNT(*) FROM submissions n WHERE n.network_hash = s.network_hash AND n.superseded_by IS NULL) AS active_network_plans
      FROM submissions s WHERE s.submitted_at >= ? AND s.submitted_at < ? ORDER BY s.submitted_at DESC, s.id DESC`).bind(from, to).all()).results,
    review: (id, status) => db.prepare('UPDATE submissions SET status = ? WHERE id = ?').bind(status, id).run(),
  };
}
