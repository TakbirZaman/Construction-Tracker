import { queryWithRetry } from '../db/index.js';

// Resource-level authorization for project routes and nested task/material/budget APIs.
export const authorizeProject = (paramName = 'projectId') => async (req, res, next) => {
  try {
    const projectId = req.params[paramName];
    if (!projectId || !Number.isInteger(Number(projectId)) || Number(projectId) <= 0) {
      return res.status(400).json({ error: 'Invalid project ID' });
    }

    let sql = 'SELECT p.id FROM projects p WHERE p.id = $1';
    const params = [Number(projectId)];

    if (req.user.role === 'manager') {
      sql += ' AND (p.manager_id = $2 OR p.created_by = $2)';
      params.push(req.user.id);
    } else if (req.user.role === 'worker') {
      sql += ' AND EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assigned_to = $2)';
      params.push(req.user.id);
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    const { rows } = await queryWithRetry(sql, params);
    if (!rows[0]) return res.status(404).json({ error: 'Project not found' });
    req.projectId = Number(rows[0].id);
    return next();
  } catch (error) {
    return next(error);
  }
};
