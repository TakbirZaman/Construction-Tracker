import { queryWithRetry } from '../db/index.js';

/**
 * Enforce the same project visibility rules for direct-ID and nested routes.
 * Administrators can access all projects; managers can access managed/created
 * projects; workers can access projects with at least one assigned task.
 */
export const requireProjectAccess = (paramName = 'id') => async (req, res, next) => {
  try {
    const projectId = req.params[paramName];
    if (!projectId || !/^\d+$/.test(String(projectId))) {
      return res.status(404).json({ error: 'Project not found' });
    }
    const { rows } = await queryWithRetry(
      `SELECT p.id
       FROM projects p
       WHERE p.id = $1
         AND (
           $2 = 'admin'
           OR ($2 = 'manager' AND (p.manager_id = $3 OR p.created_by = $3))
           OR ($2 = 'worker' AND EXISTS (
             SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assigned_to = $3
           ))
         )
       LIMIT 1`,
      [projectId, req.user.role, req.user.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Project not found' });
    next();
  } catch (error) {
    next(error);
  }
};
