import { queryWithRetry } from '../db/index.js';

export const getDashboardStats = async (req, res, next) => {
  try {
    const scope = req.user.role === 'admin'
      ? ''
      : req.user.role === 'manager'
        ? ' WHERE (p.manager_id = $1 OR p.created_by = $1)'
        : ' WHERE EXISTS (SELECT 1 FROM tasks assigned WHERE assigned.project_id = p.id AND assigned.assigned_to = $1)';
    const params = req.user.role === 'admin' ? [] : [req.user.id];

    const { rows: projects } = await queryWithRetry(`
      SELECT COUNT(*) as total,
        COUNT(CASE WHEN p.status = 'active' THEN 1 END) as active,
        COUNT(CASE WHEN p.status = 'completed' THEN 1 END) as completed,
        COUNT(CASE WHEN p.status = 'planning' THEN 1 END) as planning,
        COUNT(CASE WHEN p.status = 'on_hold' THEN 1 END) as on_hold,
        COALESCE(SUM(p.budget), 0) as total_budget
      FROM projects p${scope}
    `, params);

    let taskWhere = '';
    if (req.user.role === 'worker') {
      taskWhere = ' WHERE t.assigned_to = $1';
    } else if (req.user.role === 'manager') {
      taskWhere = ' WHERE t.project_id IN (SELECT p.id FROM projects p WHERE p.manager_id = $1 OR p.created_by = $1)';
    }
    const { rows: tasks } = await queryWithRetry(`
      SELECT COUNT(*) as total,
        COUNT(CASE WHEN t.status = 'completed' THEN 1 END) as completed,
        COUNT(CASE WHEN t.status = 'in_progress' THEN 1 END) as in_progress,
        COUNT(CASE WHEN t.status = 'pending' THEN 1 END) as pending,
        COUNT(CASE WHEN t.status = 'blocked' THEN 1 END) as blocked
      FROM tasks t${taskWhere}
    `, params);

    const { rows: budget } = await queryWithRetry(`
      SELECT COALESCE(SUM(be.planned_cost), 0) as total_planned,
        COALESCE(SUM(be.actual_cost), 0) as total_actual,
        COALESCE(SUM(be.planned_cost) - SUM(be.actual_cost), 0) as variance
      FROM budget_entries be
      JOIN projects p ON p.id = be.project_id
      ${scope}
    `, params);

    const taskActivityScope = req.user.role === 'worker'
      ? ' AND t.assigned_to = $1'
      : req.user.role === 'manager'
        ? ' AND (p.manager_id = $1 OR p.created_by = $1)'
        : '';
    const { rows: recentTasks } = await queryWithRetry(`
      SELECT t.id, t.title, t.status, t.priority, t.progress, t.updated_at,
        p.name as project_name, u.name as assignee_name, u.avatar as assignee_avatar
      FROM tasks t
      JOIN projects p ON t.project_id = p.id
      LEFT JOIN users u ON t.assigned_to = u.id
      WHERE 1=1${taskActivityScope}
      ORDER BY t.updated_at DESC
      LIMIT 5
    `, params);

    const { rows: projectProgress } = await queryWithRetry(`
      SELECT p.id, p.name, p.status,
        COUNT(DISTINCT t.id) as total_tasks,
        COUNT(DISTINCT CASE WHEN t.status = 'completed' THEN t.id END) as completed_tasks,
        CASE WHEN COUNT(DISTINCT t.id) > 0
          THEN ROUND((COUNT(DISTINCT CASE WHEN t.status='completed' THEN t.id END)::numeric / COUNT(DISTINCT t.id)::numeric) * 100, 1)
          ELSE 0
        END as progress,
        COALESCE((SELECT SUM(be.actual_cost) FROM budget_entries be WHERE be.project_id = p.id), 0) as actual_cost,
        p.budget
      FROM projects p
      LEFT JOIN tasks t ON p.id = t.project_id
      ${scope}
      GROUP BY p.id, p.name, p.status, p.budget
      ORDER BY p.created_at DESC
      LIMIT 5
    `, params);

    const { rows: budgetByCategory } = await queryWithRetry(`
      SELECT be.category, SUM(be.planned_cost) as planned, SUM(be.actual_cost) as actual
      FROM budget_entries be
      JOIN projects p ON p.id = be.project_id
      ${scope}
      GROUP BY be.category
      ORDER BY planned DESC
    `, params);

    res.json({
      projects: projects[0],
      tasks: tasks[0],
      budget: budget[0],
      recentTasks,
      projectProgress,
      budgetByCategory,
    });
  } catch (err) {
    next(err);
  }
};
