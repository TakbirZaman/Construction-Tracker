import { queryWithRetry } from '../db/index.js';

const canAccessProject = async (projectId, user) => {
  let sql = 'SELECT id FROM projects WHERE id = $1';
  const params = [projectId];
  if (user.role === 'manager') {
    sql += ' AND (manager_id = $2 OR created_by = $2)';
    params.push(user.id);
  } else if (user.role === 'worker') {
    sql += ' AND EXISTS (SELECT 1 FROM tasks WHERE project_id = projects.id AND assigned_to = $2)';
    params.push(user.id);
  } else if (user.role !== 'admin') {
    return false;
  }
  const { rows } = await queryWithRetry(sql, params);
  return rows.length > 0;
};

export const getTasksByProject = async (req, res, next) => {
  try {
    const params = [req.params.projectId];
    let query = `
      SELECT t.*, u.name as assignee_name, u.avatar as assignee_avatar
      FROM tasks t
      LEFT JOIN users u ON t.assigned_to = u.id
      WHERE t.project_id = $1
    `;
    if (req.user.role === 'worker') {
      query += ' AND t.assigned_to = $2';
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
    let sql = `SELECT t.*, u.name as assignee_name, u.avatar as assignee_avatar
      FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id
      JOIN projects p ON p.id = t.project_id
      WHERE t.id = $1`;
    const params = [req.params.id];
    if (req.params.projectId) {
      sql += ' AND t.project_id = $2';
      params.push(req.params.projectId);
      if (req.user.role === 'worker') {
        sql += ' AND t.assigned_to = $3';
        params.push(req.user.id);
      }
    } else if (req.user.role === 'manager') {
      sql += ' AND (p.manager_id = $2 OR p.created_by = $2)';
      params.push(req.user.id);
    } else if (req.user.role === 'worker') {
      sql += ' AND t.assigned_to = $2';
      params.push(req.user.id);
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    const { rows } = await queryWithRetry(sql, params);
    if (!rows[0]) return res.status(404).json({ error: 'Task not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
};

export const createTask = async (req, res, next) => {
  try {
    const { title, description, status = 'pending', priority = 'medium', assigned_to, due_date, notes } = req.body || {};
    const projectId = req.params.projectId || req.body.project_id;
    if (!title || typeof title !== 'string' || title.trim().length > 200) {
      return res.status(400).json({ error: 'A valid task title is required' });
    }
    if (!projectId || !Number.isInteger(Number(projectId)) || Number(projectId) <= 0) {
      return res.status(400).json({ error: 'A valid project_id is required' });
    }
    if (!await canAccessProject(Number(projectId), req.user)) {
      return res.status(404).json({ error: 'Project not found' });
    }
    const allowedStatuses = ['pending', 'in_progress', 'completed', 'blocked'];
    const allowedPriorities = ['low', 'medium', 'high', 'critical'];
    if (!allowedStatuses.includes(status) || !allowedPriorities.includes(priority)) {
      return res.status(400).json({ error: 'Invalid task status or priority' });
    }
    const progress = status === 'completed' ? 100 : 0;
    const { rows } = await queryWithRetry(
      `INSERT INTO tasks (project_id, title, description, status, priority, progress, assigned_to, due_date, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [Number(projectId), title.trim(), description || null, status, priority, progress, assigned_to || null, due_date || null, notes || null]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
};

export const updateTask = async (req, res, next) => {
  try {
    const { status, progress, notes } = req.body || {};
    if (req.user.role === 'worker') {
      const { rows: existing } = await queryWithRetry(
        `SELECT id FROM tasks
         WHERE id = $1 AND project_id = $2 AND assigned_to = $3`,
        [req.params.id, req.params.projectId, req.user.id]
      );
      if (!existing[0]) return res.status(404).json({ error: 'Task not found' });
      if (status !== undefined && !['pending', 'in_progress', 'completed', 'blocked'].includes(status)) {
        return res.status(400).json({ error: 'Invalid task status' });
      }
      const nextProgress = status === 'completed' ? 100
        : status === 'pending' ? 0
        : progress;
      const { rows } = await queryWithRetry(
        `UPDATE tasks SET status = COALESCE($1, status),
          progress = COALESCE($2, progress), notes = COALESCE($3, notes), updated_at = NOW()
         WHERE id = $4 AND project_id = $5 AND assigned_to = $6 RETURNING *`,
        [status ?? null, nextProgress ?? null, notes ?? null, req.params.id, req.params.projectId, req.user.id]
      );
      return res.json(rows[0]);
    }

    const { title, description, priority, assigned_to, due_date } = req.body || {};
    const projectId = req.params.projectId;
    const { rows: existing } = await queryWithRetry(
      'SELECT id FROM tasks WHERE id = $1 AND project_id = $2',
      [req.params.id, projectId]
    );
    if (!existing[0]) return res.status(404).json({ error: 'Task not found' });
    if (status !== undefined && !['pending', 'in_progress', 'completed', 'blocked'].includes(status)) {
      return res.status(400).json({ error: 'Invalid task status' });
    }
    if (priority !== undefined && !['low', 'medium', 'high', 'critical'].includes(priority)) {
      return res.status(400).json({ error: 'Invalid task priority' });
    }
    const nextProgress = status === 'completed' ? 100 : status === 'pending' ? 0 : progress;
    const { rows } = await queryWithRetry(
      `UPDATE tasks SET title = COALESCE($1, title), description = COALESCE($2, description),
        status = COALESCE($3, status), priority = COALESCE($4, priority),
        progress = COALESCE($5, progress), assigned_to = COALESCE($6, assigned_to),
        due_date = COALESCE($7, due_date), notes = COALESCE($8, notes), updated_at = NOW()
       WHERE id = $9 AND project_id = $10 RETURNING *`,
      [title ?? null, description ?? null, status ?? null, priority ?? null,
        nextProgress ?? null, assigned_to ?? null, due_date ?? null, notes ?? null,
        req.params.id, projectId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Task not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
};

export const deleteTask = async (req, res, next) => {
  try {
    const projectId = req.params.projectId;
    const params = [req.params.id];
    let sql = 'DELETE FROM tasks WHERE id = $1';
    if (projectId) {
      sql += ' AND project_id = $2';
      params.push(projectId);
    } else if (req.user.role === 'manager') {
      sql += ' AND project_id IN (SELECT id FROM projects WHERE manager_id = $2 OR created_by = $2)';
      params.push(req.user.id);
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    sql += ' RETURNING id';
    const { rows } = await queryWithRetry(sql, params);
    if (!rows[0]) return res.status(404).json({ error: 'Task not found' });
    res.json({ message: 'Task deleted successfully' });
  } catch (err) { next(err); }
};

export const getMyTasks = async (req, res, next) => {
  try {
    const { rows } = await queryWithRetry(
      `SELECT t.*, p.name as project_name, u.name as assignee_name, u.avatar as assignee_avatar
       FROM tasks t JOIN projects p ON t.project_id = p.id
       LEFT JOIN users u ON t.assigned_to = u.id
       WHERE t.assigned_to = $1 AND ($2::integer IS NULL OR t.project_id = $2)
       ORDER BY CASE t.priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
         t.due_date ASC NULLS LAST`,
      [req.user.id, req.params.projectId ? Number(req.params.projectId) : null]
    );
    res.json(rows);
  } catch (err) { next(err); }
};
