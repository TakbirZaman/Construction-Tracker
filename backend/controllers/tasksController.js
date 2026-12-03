import { queryWithRetry } from '../db/index.js';

async function canAccessProject(projectId, user) {
  let sql = 'SELECT id FROM projects p WHERE p.id = $1';
  const params = [projectId];
  if (user.role === 'manager') { sql += ' AND (p.manager_id = $2 OR p.created_by = $2)'; params.push(user.id); }
  else if (user.role === 'worker') { sql += ' AND EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assigned_to = $2)'; params.push(user.id); }
  const result = await queryWithRetry(sql, params);
  return Boolean(result.rows[0]);
}


export const getTasksByProject = async (req, res, next) => {
  try {
    const projectId = req.params.projectId || null;
    if (projectId && !(await canAccessProject(projectId, req.user))) return res.status(404).json({ error: 'Project not found' });
    let query = `
      SELECT t.*, u.name as assignee_name, u.avatar as assignee_avatar
      FROM tasks t
      LEFT JOIN users u ON t.assigned_to = u.id
      WHERE ($1::integer IS NULL OR t.project_id = $1)
    `;
    const params = [projectId];

    if (req.user.role === 'worker') {
      query += ` AND t.assigned_to = $2`;
      params.push(req.user.id);
    } else if (req.user.role === 'manager') {
      query += ` AND EXISTS (SELECT 1 FROM projects p WHERE p.id = t.project_id AND (p.manager_id = $2 OR p.created_by = $2))`;
      params.push(req.user.id);
    }

    if (req.query.status) {
      query += ` AND t.status = $${params.length + 1}`;
      params.push(req.query.status);
    }

    query += ' ORDER BY t.created_at DESC';
    const { rows } = await queryWithRetry(query, params);
    res.json(rows);
  } catch (err) { next(err); }
};

export const getTaskById = async (req, res, next) => {
  try {
    const { rows } = await queryWithRetry(
      `SELECT t.*, u.name as assignee_name, u.avatar as assignee_avatar
       FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id
       JOIN projects p ON p.id = t.project_id
       WHERE t.id = $1 AND ($2::int IS NULL OR t.project_id = $2)
         AND ($3 <> 'worker' OR t.assigned_to = $4)`,
      [req.params.id, req.params.projectId || null, req.user.role, req.user.id]
    );
    if (!rows[0] || !(await canAccessProject(rows[0].project_id, req.user)) || (req.user.role === 'worker' && rows[0].assigned_to !== req.user.id)) return res.status(404).json({ error: 'Task not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
};

export const createTask = async (req, res, next) => {
  try {
    const { project_id, title, description, status = 'pending', priority = 'medium', assigned_to, due_date, notes } = req.body;

    if (!title) return res.status(400).json({ error: 'Task title is required' });

    const pid = req.params.projectId || project_id;
    if (!pid || !(await canAccessProject(pid, req.user))) return res.status(404).json({ error: 'Project not found' });

    // Auto-set progress based on status
    const progress = status === 'completed' ? 100 : status === 'pending' ? 0 : 0;

    const { rows } = await queryWithRetry(
      `INSERT INTO tasks (project_id, title, description, status, priority, progress, assigned_to, due_date, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [pid, title, description, status, priority, progress, assigned_to || null, due_date || null, notes]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
};

export const updateTask = async (req, res, next) => {
  try {
    let { title, description, status, priority, progress, assigned_to, due_date, notes } = req.body;

    // Workers can only update status, progress, notes
    const { rows: existingRows } = await queryWithRetry('SELECT * FROM tasks WHERE id = $1', [req.params.id]);
    const existing = existingRows[0];
    if (!existing || (req.params.projectId && Number(existing.project_id) !== Number(req.params.projectId)) || !(await canAccessProject(existing.project_id, req.user))) return res.status(404).json({ error: 'Task not found' });
    if (req.user.role === 'worker') {
      if (existing.assigned_to !== req.user.id) return res.status(403).json({ error: 'Not authorized to update this task' });
      title = description = priority = assigned_to = due_date = undefined;
    }

    // Auto-rules
    if (status === 'completed') progress = 100;
    if (status === 'pending') progress = 0;

    const { rows } = await queryWithRetry(
      `UPDATE tasks SET
        title = COALESCE($1, title),
        description = COALESCE($2, description),
        status = COALESCE($3, status),
        priority = COALESCE($4, priority),
        progress = COALESCE($5, progress),
        assigned_to = COALESCE($6, assigned_to),
        due_date = COALESCE($7, due_date),
        notes = COALESCE($8, notes),
        updated_at = NOW()
       WHERE id = $9 AND project_id = $10 RETURNING *`,
      [title, description, status, priority, progress, assigned_to || null, due_date || null, notes, req.params.id, existing.project_id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Task not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
};

export const deleteTask = async (req, res, next) => {
  try {
    const { rows: existing } = await queryWithRetry('SELECT project_id FROM tasks WHERE id = $1', [req.params.id]);
    if (!existing[0] || (req.params.projectId && Number(existing[0].project_id) !== Number(req.params.projectId)) || !(await canAccessProject(existing[0].project_id, req.user))) return res.status(404).json({ error: 'Task not found' });
    const { rows } = await queryWithRetry('DELETE FROM tasks WHERE id = $1 AND project_id = $2 RETURNING id', [req.params.id, existing[0].project_id]);
    if (!rows[0]) return res.status(404).json({ error: 'Task not found' });
    res.json({ message: 'Task deleted successfully' });
  } catch (err) { next(err); }
};

export const getMyTasks = async (req, res, next) => {
  try {
    const { rows } = await queryWithRetry(
      `SELECT t.*, p.name as project_name, u.name as assignee_name, u.avatar as assignee_avatar
       FROM tasks t
       JOIN projects p ON t.project_id = p.id
       LEFT JOIN users u ON t.assigned_to = u.id
       WHERE t.assigned_to = $1
         AND ($2::int IS NULL OR t.project_id = $2)
       ORDER BY
         CASE t.priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
         t.due_date ASC NULLS LAST`,
      [req.user.id, req.params.projectId || null]
    );
    res.json(rows);
  } catch (err) { next(err); }
};
