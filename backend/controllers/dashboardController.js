import { queryWithRetry } from '../db/index.js';

const projectScope = (user, alias = 'p', offset = 1) => {
  if (user.role === 'admin') return { sql: '', params: [] };
  if (user.role === 'manager') {
    return {
      sql: ` AND (${alias}.manager_id = $${offset} OR ${alias}.created_by = $${offset + 1})`,
      params: [user.id, user.id],
    };
  }
  return {
    sql: ` AND EXISTS (SELECT 1 FROM tasks access_task WHERE access_task.project_id = ${alias}.id AND access_task.assigned_to = $${offset})`,
    params: [user.id],
  };
};

const taskScope = (user, alias = 't', offset = 1) => {
  if (user.role === 'admin') return { sql: '', params: [] };
  if (user.role === 'manager') {
    return {
      sql: ` AND EXISTS (SELECT 1 FROM projects access_project WHERE access_project.id = ${alias}.project_id AND (access_project.manager_id = $${offset} OR access_project.created_by = $${offset + 1}))`,
      params: [user.id, user.id],
    };
  }
  return { sql: ` AND ${alias}.assigned_to = $${offset}`, params: [user.id] };
};

export const getDashboardStats = async (req, res, next) => {
  try {
    const projectAccess = projectScope(req.user, 'p', 1);
    const taskAccess = taskScope(req.user, 't', 1);

    const { rows: projects } = await queryWithRetry(`
      SELECT
        COUNT(*) as total,
        COUNT(CASE WHEN status = 'active' THEN 1 END) as active,
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed,
        COUNT(CASE WHEN status = 'planning' THEN 1 END) as planning,
        COUNT(CASE WHEN status = 'on_hold' THEN 1 END) as on_hold,
        COALESCE(SUM(budget), 0) as total_budget
      FROM projects p
      WHERE TRUE${projectAccess.sql}
    `, projectAccess.params);

    const { rows: tasks } = await queryWithRetry(`
      SELECT
        COUNT(*) as total,
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed,
        COUNT(CASE WHEN status = 'in_progress' THEN 1 END) as in_progress,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending,
        COUNT(CASE WHEN status = 'blocked' THEN 1 END) as blocked
      FROM tasks t
      WHERE TRUE${taskAccess.sql}
    `, taskAccess.params);

    let budget = [{ total_planned: 0, total_actual: 0, variance: 0 }];
    let budgetByCategory = [];
    if (req.user.role !== 'worker') {
      const { rows } = await queryWithRetry(`
        SELECT
          COALESCE(SUM(be.planned_cost), 0) as total_planned,
          COALESCE(SUM(be.actual_cost), 0) as total_actual,
          COALESCE(SUM(be.planned_cost) - SUM(be.actual_cost), 0) as variance
        FROM budget_entries be
        JOIN projects p ON p.id = be.project_id
        WHERE TRUE${projectAccess.sql}
      `, projectAccess.params);
      budget = rows;

      const { rows: categories } = await queryWithRetry(`
        SELECT be.category, SUM(be.planned_cost) as planned, SUM(be.actual_cost) as actual
        FROM budget_entries be
        JOIN projects p ON p.id = be.project_id
        WHERE TRUE${projectAccess.sql}
        GROUP BY be.category
        ORDER BY planned DESC
      `, projectAccess.params);
      budgetByCategory = categories;
    }

    const { rows: recentTasks } = await queryWithRetry(`
      SELECT t.id, t.title, t.status, t.priority, t.progress, t.updated_at,
        p.name as project_name, u.name as assignee_name, u.avatar as assignee_avatar
      FROM tasks t
      JOIN projects p ON p.id = t.project_id
      LEFT JOIN users u ON u.id = t.assigned_to
      WHERE TRUE${taskAccess.sql}
      ORDER BY t.updated_at DESC
      LIMIT 5
    `, taskAccess.params);

    const budgetColumns = req.user.role === 'worker'
      ? '0::numeric as actual_cost, 0::numeric as budget'
      : 'COALESCE(SUM(be.actual_cost), 0) as actual_cost, p.budget';
    const { rows: projectProgress } = await queryWithRetry(`
      SELECT
        p.id, p.name, p.status,
        COUNT(DISTINCT t.id) as total_tasks,
        COUNT(DISTINCT CASE WHEN t.status = 'completed' THEN t.id END) as completed_tasks,
        CASE WHEN COUNT(DISTINCT t.id) > 0
          THEN ROUND((COUNT(DISTINCT CASE WHEN t.status='completed' THEN t.id END)::numeric / COUNT(DISTINCT t.id)::numeric)*100,1)
          ELSE 0
        END as progress,
        ${budgetColumns}
      FROM projects p
      LEFT JOIN tasks t ON p.id = t.project_id
      LEFT JOIN budget_entries be ON p.id = be.project_id
      WHERE TRUE${projectAccess.sql}
      GROUP BY p.id, p.name, p.status, p.budget
      ORDER BY p.created_at DESC
      LIMIT 5
    `, projectAccess.params);

    res.json({
      projects: projects[0],
      tasks: tasks[0],
      budget: budget[0],
      recentTasks,
      projectProgress,
      budgetByCategory,
    });
  } catch (err) { next(err); }
};
